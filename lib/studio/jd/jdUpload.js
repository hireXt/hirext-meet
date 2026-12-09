export const JD_MIN_LENGTH = 50;
export const JD_MAX_LENGTH = 12_000;
export const JD_MAX_FILE_BYTES = 8 * 1024 * 1024;
export const JD_ALLOWED_FILE_EXTENSIONS = ['.txt', '.md', '.pdf', '.docx'];

export function validateJdFile(file) {
  if (!file) return { ok: false, error: 'No file selected.' };
  const name = String(file.name || '');
  const extension = `.${String(name.split('.').pop() || '').toLowerCase()}`;
  if (!JD_ALLOWED_FILE_EXTENSIONS.includes(extension)) {
    return {
      ok: false,
      error: 'Unsupported file type. Use .txt, .md, .pdf, or .docx.',
    };
  }
  if (file.size > JD_MAX_FILE_BYTES) {
    return {
      ok: false,
      error: `File is too large (maximum ${JD_MAX_FILE_BYTES / (1024 * 1024)} MB).`,
    };
  }
  return { ok: true, extension };
}

export function buildJdFormData(file) {
  const formData = new FormData();
  formData.append('file', file);
  return formData;
}

export function normalizeJdText(value) {
  return String(value || '').trim().slice(0, JD_MAX_LENGTH);
}

export function validateJdText(value) {
  const normalized = normalizeJdText(value);
  if (normalized.length < JD_MIN_LENGTH) {
    return {
      ok: false,
      normalized,
      error: `Add at least ${JD_MIN_LENGTH} characters of job description.`,
    };
  }
  return { ok: true, normalized, error: '' };
}