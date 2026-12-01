// The port of an absolute URL whose host has a dotted name.
const ABSOLUTE_URL_PORT = /^[A-Z]+?:\/\/[A-Z\d\.-]{2,}\.[A-Z]{2,}:(\d{2,5})?/i;

export const parseHeaders = (
  headers: Record<string, string | string[] | undefined> | Headers
): Record<string, string> => {
  const result: Record<string, string> = {};
  const add = (value: string | string[] | undefined, key: string) => {
    const name = key.toLowerCase();
    // Repeated If-None-Match values form one list, as Headers joins them.
    result[name] = Array.isArray(value)
      ? name === 'if-none-match'
        ? value.join(', ')
        : value[0]
      : value || '';
  };
  if (typeof headers.forEach === 'function') {
    headers.forEach(add);
  } else {
    for (const [key, value] of Object.entries(headers)) {
      add(value, key);
    }
  }

  return result;
};

export const parsePort = (port: string | number | undefined) =>
  typeof port === 'string' ? parseInt(port, 10) : port;

export const parseUrl = (url: string | URL) => {
  if (url instanceof URL) {
    return url;
  }

  const portMatch = ABSOLUTE_URL_PORT.exec(url);
  let port: number | undefined = undefined;
  if (portMatch?.length === 2) {
    port = parsePort(portMatch[1]);
  }

  const { pathname, search } = new URL(url, 'http://localhost');
  const parsedUrl = new URL(
    'http://localhost' + (port ? `:${port}` : '') + pathname + search
  );

  return parsedUrl;
};
