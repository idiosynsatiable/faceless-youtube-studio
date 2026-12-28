export const LEGACY_BLOCK: string;
export function isFnjProject(scope?: { userId?: string; projectId?: string; title?: string; metadata?: unknown; series?: string; inputs?: string[] }): boolean;
export function rejectLegacy(scope: Parameters<typeof isFnjProject>[0]): void;
