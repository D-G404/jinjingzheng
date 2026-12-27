const basePath = import.meta.env.BASE_URL.replace(/\/$/, '');

export function appPath(path: string): string {
  return `${basePath}${path}`;
}

export function logicalPath(path: string): string {
  if (basePath && path === basePath) return '/';
  return basePath && path.startsWith(`${basePath}/`) ? path.slice(basePath.length) : path;
}
