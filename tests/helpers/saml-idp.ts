// A stand-in SAML identity provider for tests: its own key and certificate
// (made fresh each run, never a real one), signed sign-in responses and signed
// logout requests, the way Okta or Entra would send them.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';

// samlify is the SSO plugin's own dependency: load the copy it uses.
const need = createRequire(realpathSync(new URL('../../node_modules/@better-auth/sso/package.json', import.meta.url).pathname));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const saml = need('samlify') as any;
saml.setSchemaValidator({ validate: async () => 'OK' });

export function samlKeys() {
  const dir = mkdtempSync(join(tmpdir(), 'cv-saml-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=Test IdP', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore' });
    return { key: readFileSync(join(dir, 'k.pem'), 'utf8'), cert: readFileSync(join(dir, 'c.pem'), 'utf8') };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const RESPONSE = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="{ID}" Version="2.0" IssueInstant="{IssueInstant}" Destination="{Destination}" InResponseTo="{InResponseTo}"><saml:Issuer>{Issuer}</saml:Issuer><samlp:Status><samlp:StatusCode Value="{StatusCode}"/></samlp:Status><saml:Assertion ID="{AssertionID}" Version="2.0" IssueInstant="{IssueInstant}"><saml:Issuer>{Issuer}</saml:Issuer><saml:Subject><saml:NameID Format="{NameIDFormat}">{NameID}</saml:NameID><saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData NotOnOrAfter="{SubjectConfirmationDataNotOnOrAfter}" Recipient="{SubjectRecipient}" InResponseTo="{InResponseTo}"/></saml:SubjectConfirmation></saml:Subject><saml:Conditions NotBefore="{ConditionsNotBefore}" NotOnOrAfter="{ConditionsNotOnOrAfter}"><saml:AudienceRestriction><saml:Audience>{Audience}</saml:Audience></saml:AudienceRestriction></saml:Conditions><saml:AuthnStatement AuthnInstant="{IssueInstant}" SessionIndex="{SessionIndex}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement><saml:AttributeStatement><saml:Attribute Name="email" NameFormat="urn:oasis:names:tc:SAML:2.0:attrname-format:basic"><saml:AttributeValue>{Email}</saml:AttributeValue></saml:Attribute><saml:Attribute Name="displayName" NameFormat="urn:oasis:names:tc:SAML:2.0:attrname-format:basic"><saml:AttributeValue>{DisplayName}</saml:AttributeValue></saml:Attribute></saml:AttributeStatement></saml:Assertion></samlp:Response>`;

const EMAIL = 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress';

export function samlIdp(o: { entityID: string; entryPoint: string; logoutUrl: string; key: string; cert: string }) {
  const idp = saml.IdentityProvider({
    entityID: o.entityID,
    privateKey: o.key,
    signingCert: o.cert,
    isAssertionEncrypted: false,
    nameIDFormat: [EMAIL],
    singleSignOnService: [{ Binding: 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect', Location: o.entryPoint }],
    singleLogoutService: [{ Binding: 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect', Location: o.logoutUrl }],
    loginResponseTemplate: { context: RESPONSE, attributes: [] },
  });
  /** The request id inside the redirect our sign-in sent to the provider. */
  const requestId = (redirect: string) => {
    const xml = inflateRawSync(Buffer.from(new URL(redirect).searchParams.get('SAMLRequest')!, 'base64')).toString('utf8');
    return /\bID="([^"]+)"/.exec(xml)![1]!;
  };
  return {
    requestId,
    /** The signed answer the provider posts back after the person signs in there. */
    async answer(spMetadata: string, redirect: string, person: { email: string; name: string }, change: { inResponseTo?: string; key?: string } = {}) {
      const sp = saml.ServiceProvider({ metadata: spMetadata });
      const signer = change.key ? saml.IdentityProvider({ entityID: o.entityID, privateKey: change.key, signingCert: o.cert, nameIDFormat: [EMAIL], singleSignOnService: [{ Binding: 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect', Location: o.entryPoint }], loginResponseTemplate: { context: RESPONSE, attributes: [] } }) : idp;
      const id = change.inResponseTo ?? requestId(redirect);
      const acs = sp.entityMeta.getAssertionConsumerService('post') as string;
      const now = new Date();
      const r = await signer.createLoginResponse(sp, { extract: { request: { id } } }, 'post', { email: person.email }, (template: string) => {
        const rid = `_${crypto.randomUUID()}`;
        const tags: Record<string, string> = {
          ID: rid, AssertionID: `_${crypto.randomUUID()}`, Destination: acs, SubjectRecipient: acs, Audience: sp.entityMeta.getEntityID(), Issuer: o.entityID,
          IssueInstant: now.toISOString(), StatusCode: 'urn:oasis:names:tc:SAML:2.0:status:Success',
          ConditionsNotBefore: new Date(now.getTime() - 60e3).toISOString(), ConditionsNotOnOrAfter: new Date(now.getTime() + 5 * 60e3).toISOString(), SubjectConfirmationDataNotOnOrAfter: new Date(now.getTime() + 5 * 60e3).toISOString(),
          NameIDFormat: EMAIL, NameID: person.email, InResponseTo: id, SessionIndex: `_${crypto.randomUUID()}`, Email: person.email, DisplayName: person.name,
        };
        return { id: rid, context: template.replace(/\{(\w+)\}/g, (_m, k: string) => tags[k] ?? '') };
      });
      return { SAMLResponse: r.context as string, RelayState: new URL(redirect).searchParams.get('RelayState') ?? '' };
    },
    /** "This person signed out at the provider", as the form the provider posts to us. Signed unless told otherwise. */
    logout(spMetadata: string, email: string, signed = true) {
      const sp = saml.ServiceProvider({ metadata: spMetadata, wantLogoutRequestSigned: signed });
      const r = idp.createLogoutRequest(sp, 'post', { logoutNameID: email });
      return { SAMLRequest: r.context as string };
    },
  };
}
