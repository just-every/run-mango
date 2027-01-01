// The browser uses Base's one loopback meaning, never its server entry.
declare module '@/vendor/base/operator-auth/loopback.mjs' {
  export function isLoopbackHost(hostname: string): boolean;
}
