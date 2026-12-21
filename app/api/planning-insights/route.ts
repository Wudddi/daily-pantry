import { actorFrom, json, readInventory } from '@/lib/inventory-store';
import { readHealth } from '@/lib/health-store';
import { planningDate } from '@/lib/plan-guidance.mjs';
import { planningInsights } from '@/lib/planning-insights.mjs';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const actor = actorFrom(request);
    const targetDate = planningDate(new URL(request.url).searchParams.get('targetDate') ?? undefined);
    const [inventory, health] = await Promise.all([readInventory(actor), readHealth(actor)]);
    const result = planningInsights(inventory.state, health.state, { targetDate });
    return json(result, result.available ? 200 : 503);
  } catch (error) {
    const { status } = error as { status?: number };
    return json({ available: false }, status === 401 || status === 400 ? status : 503);
  }
}
