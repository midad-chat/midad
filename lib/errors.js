// Every provider failure becomes one short Arabic sentence for the bubble plus
// the technical detail kept behind an expander. Raw JSON, English and stack
// traces never reach the chat text.

export function describeError(error) {
  const raw = String((error && error.message) || error || '');
  const detail = raw.slice(0, 1200);
  const status = Number((/provider error (\d{3})/i.exec(raw) || [])[1] || 0);
  const tokensPerMinute = /tokens per minute|TPM|rate_limit_exceeded/i.test(raw);
  const requestTooLarge = /request too large|reduce the length|context_length_exceeded/i.test(raw);

  if (status === 413 || requestTooLarge) {
    return {
      code: 'too_large',
      retryable: false,
      arabic:
        'الملف أو المحادثة أكبر من سعة النموذج في الطلب الواحد، فهقرأ الملف على أجزاء وأجيبك من خلاصتها.',
      detail,
    };
  }
  if (status === 429 || tokensPerMinute) {
    return {
      code: 'rate_limit',
      retryable: true,
      arabic: 'النموذج مشغول شوية (وصلنا لحد الاستخدام في الدقيقة). بستنى لحظة وبعيد المحاولة.',
      detail,
    };
  }
  if (status === 401 || status === 403) {
    return {
      code: 'auth',
      retryable: false,
      arabic: 'مفتاح النموذج على السيرفر مش مقبول دلوقتي، فمش هقدر أجيب إجابة.',
      detail,
    };
  }
  if (status >= 500) {
    return {
      code: 'provider_down',
      retryable: true,
      arabic: 'خدمة النموذج وقعت مؤقتاً، بجرّب تاني حالاً.',
      detail,
    };
  }
  if (/abort|timeout|timed out|fetch failed|ECONN|network|socket/i.test(raw)) {
    return {
      code: 'network',
      retryable: true,
      arabic: 'الاتصال بالنموذج انقطع، بجرّب تاني.',
      detail,
    };
  }
  return {
    code: 'unknown',
    retryable: true,
    arabic: 'حصلت مشكلة في توليد الرد، بجرّب تاني.',
    detail,
  };
}

// Shape used in JSON error responses and in the stream error marker.
export function errorPayload(error) {
  const info = describeError(error);
  return { arabic: info.arabic, detail: info.detail, code: info.code };
}
