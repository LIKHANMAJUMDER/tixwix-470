import { startPayment } from "@/controllers/checkout";
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return startPayment(request, id);
}
