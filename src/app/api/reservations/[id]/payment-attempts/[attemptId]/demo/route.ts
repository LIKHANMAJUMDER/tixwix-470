import { simulatePayment } from "@/controllers/checkout";
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; attemptId: string }> },
) {
  const { id, attemptId } = await params;
  return simulatePayment(request, id, attemptId);
}
