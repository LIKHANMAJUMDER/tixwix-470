import { getBookingCare, updateBookingCare } from "@/controllers/post-purchase";
export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };
export async function GET(request: Request, { params }: Context) {
  return getBookingCare(request, (await params).id);
}
export async function POST(request: Request, { params }: Context) {
  return updateBookingCare(request, (await params).id);
}
