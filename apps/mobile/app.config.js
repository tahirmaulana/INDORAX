function parseWebOrigins(value) {
  return (value ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
    .map((origin) => {
      let url;
      try {
        url = new URL(origin);
      } catch {
        throw new Error(`Invalid EXPO_PUBLIC_INDORAX_WEB_ORIGINS entry: ${origin}`);
      }
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.pathname !== '/' ||
        url.search ||
        url.hash
      ) {
        throw new Error(`EXPO_PUBLIC_INDORAX_WEB_ORIGINS must contain origins only: ${origin}`);
      }
      return url.origin;
    });
}

module.exports = ({ config }) => ({
  ...config,
  extra: {
    ...config.extra,
    indoraxWebOrigins: parseWebOrigins(
      process.env.EXPO_PUBLIC_INDORAX_WEB_ORIGINS ||
        'https://indorax-tahir.up.railway.app'
    )
  }
});
