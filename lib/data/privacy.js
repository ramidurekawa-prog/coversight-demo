/**
 * Contact details Coversight never keeps (docs/PRIVACY.md).
 *
 * A POS or scheduler sends more than the figures need: a guest's name, email
 * and phone on a check, a delivery address, a loyalty number, a staff member's
 * email and phone. No figure, check or page reads any of them, and the privacy
 * policy says Coversight does not collect guest contact details, so they are
 * taken out before anything is stored, the original payload included
 * (server/storage.ts keepRaw, server/pos-sync.ts).
 *
 * The rule is by field name, at any depth, so a field a provider adds later
 * under one of these names is dropped too. What stays: amounts, times, item
 * names, ids, and a staff member's name (the room's own labor and schedule
 * pages show it to the roles allowed to see it).
 *
 * Pure: no imports, no I/O. Idempotent: scrubbing twice gives the same result.
 */

/** Field names removed wherever they appear (compared lower-case). */
export const CONTACT_FIELDS = Object.freeze([
  // A guest on a check, and a loyalty or gift card that points at one.
  'customer', 'customers', 'guest', 'guestinfo', 'appliedloyaltyinfo', 'loyaltyidentifier', 'maskedloyaltyidentifier',
  'tabname', 'giftcardinfo',
  // Where a delivery or pickup went, and notes about the car or the door.
  'deliveryinfo', 'curbsidepickupinfo', 'address', 'address1', 'address2', 'streetaddress', 'zipcode', 'postalcode', 'latitude', 'longitude',
  // Card holder details on a payment (amounts and the card type stay).
  'cardholdername', 'cardholderfirstname', 'cardholderlastname', 'last4digits', 'last4', 'cardpaymentid', 'emailaddress',
  // Free text a guest or a server typed (special requests, delivery notes, comments): it can hold a name or a
  // phone number, and no figure reads it.
  'customername', 'guestname', 'specialrequest', 'specialrequests', 'specialinstructions', 'deliverynotes', 'note', 'notes', 'comment', 'comments',
  // Ways to reach a person.
  'email', 'phone', 'phonenumber', 'phonenumbercountrycode', 'phonecountrycode', 'mobile', 'mobilenumber',
  // Ids and codes that tie a staff member to records outside the restaurant, or let someone sign in as them.
  'externalemployeeid', 'passcode', 'ssn', 'socialsecuritynumber', 'birthdate', 'dateofbirth', 'homeaddress',
]);

const DROP = new Set(CONTACT_FIELDS);

/**
 * A copy of `body` without any contact field, at any depth. Strings (a CSV as
 * sent) and other non-objects come back unchanged; arrays keep their order.
 * @template T
 * @param {T} body
 * @returns {T}
 */
export function withoutContacts(body) {
  if (Array.isArray(body)) return /** @type {any} */ (body.map(withoutContacts));
  if (!body || typeof body !== 'object') return body;
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [k, v] of Object.entries(body)) {
    if (DROP.has(k.toLowerCase())) continue;
    out[k] = withoutContacts(v);
  }
  return /** @type {any} */ (out);
}

/** Whether `body` still holds a contact field anywhere (tests, and a check before anything leaves). */
export function hasContacts(body) {
  if (Array.isArray(body)) return body.some(hasContacts);
  if (!body || typeof body !== 'object') return false;
  return Object.entries(body).some(([k, v]) => DROP.has(k.toLowerCase()) || hasContacts(v));
}
