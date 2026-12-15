import { blogCard } from "./og/card";

export { size, contentType } from "./og/card";
export const alt = "A Podway blog post";

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  return blogCard((await params).slug);
}
