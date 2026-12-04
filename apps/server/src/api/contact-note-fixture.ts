/**
 * Test helper: owner entry of a contact booking needs a payee and a note, so API tests that only
 * care about contact money add invented ones to their booking requests.
 */
export function withContactNote(method: string, path: string, body: unknown): unknown {
  const target = path.replace(/^\/api/, '');
  const isCreate = method === 'POST' && target === '/bookings';
  const isPatch = method === 'PATCH' && /^\/bookings\/[^/]+$/.test(target);
  if ((!isCreate && !isPatch) || typeof body !== 'object' || body === null) return body;
  const input = body as Record<string, unknown>;
  const splits = input['splits'];
  if (
    !Array.isArray(splits) ||
    !splits.some(
      (s) => typeof s === 'object' && s !== null && (s as { contactId?: unknown }).contactId,
    )
  )
    return body;
  return {
    ...input,
    ...(isCreate && !input['payeeId'] && !input['payeeName'] ? { payeeName: 'Händler X' } : {}),
    ...(input['memo'] === undefined ? { memo: 'Notiz' } : {}),
  };
}
