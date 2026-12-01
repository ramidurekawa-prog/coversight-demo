import { Screen } from '../../../components/screen';
import { FINDING_IDS } from '../../../lib/pages';

// Sample findings are pre-rendered; a real group's finding (its own id) renders on demand, and the screen says so when the group has no such finding.
export const dynamicParams = true;
export function generateStaticParams() {
  return FINDING_IDS.map((id) => ({ id }));
}
export const metadata = { title: 'Finding · Coversight Demo' };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <Screen page="finding" id={id} />;
}
