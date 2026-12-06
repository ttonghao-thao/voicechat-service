import { z } from 'zod'

// Keep the wire schema flat for providers that mishandle tool argument unions.
// The runner checks the route-specific fields before accepting a terminal.
export const completionSchema = z.strictObject({
  route: z.enum(['knowledge_analysis', 'clarification']),
  message: z.string().trim().min(1).max(2400),
  missing: z.array(z.enum(['city', 'date', 'topic', 'product', 'other'])).max(5).optional(),
})
