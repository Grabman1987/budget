import { ASTRA_PREVIEW } from './astra-preview';

/** Astra and the previous design use the same accessible components and routes. */
export const REDESIGN_ENABLED = ASTRA_PREVIEW || import.meta.env['VITE_BUDGET_REDESIGN'] === '1';
