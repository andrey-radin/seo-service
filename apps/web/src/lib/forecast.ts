import { z } from "zod";

export const forecastRequestSchema = z.object({
  queryFrequency: z.number().finite().nonnegative(),
  baselineClicks: z.number().finite().nonnegative(),
  businessValue: z.number().finite().min(0).max(100),
  currentPosition: z.number().finite().positive(),
  domainAuthority: z.number().finite().min(0).max(100),
  effort: z.number().finite().min(1).max(10),
  competitorStrength: z.number().finite().min(0).max(100),
}).strict();
