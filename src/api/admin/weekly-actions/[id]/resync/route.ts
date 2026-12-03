import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { resyncWeeklyActionPricesWorkflow } from "../../../../../workflows/weekly-action"
import { revalidateStorefronts } from "../../../../../lib/revalidate"

/** Recompute the sale price list for this weekly action from its stored rules. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const { id } = req.params

  const { result } = await resyncWeeklyActionPricesWorkflow(req.scope).run({
    input: { weekly_action_id: id },
  })

  // If this action is currently active, resync just rewrote the live was/now
  // prices — bust the storefront caches so the new amounts show immediately.
  await revalidateStorefronts("weekly-action,products").catch(() => {})

  return res.json({ weekly_action_id: id, ...result })
}
