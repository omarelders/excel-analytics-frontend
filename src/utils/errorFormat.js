function formatDetailValue(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || '';
  }

  if (Array.isArray(value)) {
    const parts = value
      .map((item) => {
        if (typeof item === 'string') {
          return item.trim();
        }
        if (item && typeof item === 'object') {
          const msg = typeof item.msg === 'string' ? item.msg.trim() : '';
          if (msg) {
            const loc = Array.isArray(item.loc)
              ? item.loc
                  .filter((seg) => seg !== 'body' && seg !== 'query' && seg !== 'path')
                  .join('.')
              : '';
            return loc ? `${loc}: ${msg}` : msg;
          }
          return (
            formatDetailValue(item.message) ||
            formatDetailValue(item.detail) ||
            formatDetailValue(item.error)
          );
        }
        return '';
      })
      .filter(Boolean);
    return parts.join('; ');
  }

  if (value && typeof value === 'object') {
    return (
      formatDetailValue(value.message) ||
      formatDetailValue(value.detail) ||
      formatDetailValue(value.error)
    );
  }

  return '';
}

function extractFromPayload(payload) {
  if (payload === null || payload === undefined) {
    return '';
  }

  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (!trimmed) {
      return '';
    }
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        const extracted = extractFromPayload(parsed);
        if (extracted) {
          return extracted;
        }
      } catch {
        // Treat as plain text if not valid JSON
      }
    }
    if (trimmed.startsWith('<')) {
      return '';
    }
    return trimmed;
  }

  if (Array.isArray(payload)) {
    return formatDetailValue(payload);
  }

  if (typeof payload === 'object') {
    return (
      formatDetailValue(payload.detail) ||
      formatDetailValue(payload.error) ||
      formatDetailValue(payload.message)
    );
  }

  return '';
}

export function extractApiErrorMessage(errOrPayload, fallback = 'Request failed') {
  const safeFallback =
    typeof fallback === 'string' && fallback.trim() ? fallback.trim() : 'Request failed';

  if (errOrPayload === null || errOrPayload === undefined) {
    return safeFallback;
  }

  if (typeof errOrPayload === 'string') {
    return extractFromPayload(errOrPayload) || safeFallback;
  }

  if (typeof errOrPayload === 'object') {
    if (errOrPayload.response && errOrPayload.response.data !== undefined) {
      const fromResponse = extractFromPayload(errOrPayload.response.data);
      if (fromResponse) {
        return fromResponse;
      }
    }

    const direct = extractFromPayload(errOrPayload);
    if (direct) {
      return direct;
    }
  }

  return safeFallback;
}
