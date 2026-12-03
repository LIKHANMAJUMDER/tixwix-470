import { checkoutPromo } from "@/controllers/checkout";
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return checkoutPromo(request, id);
}
