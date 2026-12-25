import { actorFrom, readInventory, mutateInventory, safeState, json, boundedJson, requireSameOrigin, errorResponse } from '@/lib/inventory-store';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try { return json(safeState(await readInventory(actorFrom(request)))); }
  catch (error) { return errorResponse(error); }
}

export async function POST(request: Request) {
  try {
    const actor = actorFrom(request);
    requireSameOrigin(request);
    // Only a same-origin, explicitly marked inventory restore may use the larger
    // input budget. MCP commands and ordinary inventory edits stay bounded.
    const restore = request.headers.get('x-pantry-restore') === '1';
    const payload = await boundedJson(request, restore ? 12 * 1024 * 1024 : undefined);
    if (restore && payload?.action !== 'restore') return json({ error: 'Invalid backup request.' }, 400);
    return json(safeState(await mutateInventory(actor, payload)));
  } catch (error) { return errorResponse(error); }
}
