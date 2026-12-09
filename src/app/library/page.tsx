import { Library } from "@/components/conversations/library";

export default async function LibraryPage({ searchParams }: { searchParams: Promise<{ item?: string | string[] }> }) {
  const { item } = await searchParams;
  return <Library itemId={typeof item === "string" ? item : undefined} />;
}
