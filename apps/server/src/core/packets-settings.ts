import { z } from "zod";

export interface PacketsSettingsPayload {
  packetsEnabled?: boolean;
  packetsRootName?: string;
}

export const packetsSettingsSchemaShape = {
  packetsEnabled: z.boolean().optional(),
  packetsRootName: z.string().min(1).max(100).optional(),
};
