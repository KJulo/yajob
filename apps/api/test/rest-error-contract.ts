import { expect } from 'vitest';

interface ErrorDeclaration {
  data?: { safeParse(value: unknown): { success: boolean } };
}

export async function expectDeclaredError(
  response: Response,
  code: string,
  status: number,
  declaration: ErrorDeclaration,
): Promise<void> {
  expect(response.status).toBe(status);
  const body = (await response.json()) as {
    code: string;
    status: number;
    message: string;
    data?: unknown;
  };
  expect(body).toMatchObject({ code, status });
  expect(typeof body.message).toBe('string');
  if (declaration.data) expect(declaration.data.safeParse(body.data).success).toBe(true);
  else expect(body.data).toBeUndefined();
}
