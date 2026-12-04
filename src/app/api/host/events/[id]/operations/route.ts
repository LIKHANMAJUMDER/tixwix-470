import { getOperations, updateOperations } from "@/controllers/post-purchase";
export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };
export async function GET(request: Request, { params }: Context) {
  return getOperations(request, (await params).id);
}
export async function POST(request: Request, { params }: Context) {
  return updateOperations(request, (await params).id);
}
