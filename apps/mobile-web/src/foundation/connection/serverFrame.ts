export interface ServerFrame {
  value: Record<string, unknown>;
  type: string;
  length: number;
}

export function decodeServerFrame(data: unknown, maximumLength = Infinity): ServerFrame | null {
  if (typeof data !== "string" || data.length > maximumLength) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(data);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return null;
    }
    const record = value as Record<string, unknown>;
    return typeof record.type === "string"
      ? { value: record, type: record.type, length: data.length }
      : null;
  } catch {
    return null;
  }
}

export function lazyServerFrameHandler<T>(
  load: () => Promise<(frame: ServerFrame) => T | null>,
  isActive: () => boolean,
  accept: (response: T) => void,
  fail: () => void,
): (frame: ServerFrame) => Promise<void> {
  // All readers await the same import. Its continuations run in arrival order,
  // even when a burst arrives while the protocol chunk is still downloading.
  let ready: ReturnType<typeof load> | undefined;
  return async (frame) => {
    try {
      const validate = await (ready ??= load());
      if (!isActive()) {
        return;
      }
      const response = validate(frame);
      if (response !== null) {
        accept(response);
      }
    } catch {
      if (isActive()) {
        fail();
      }
    }
  };
}
