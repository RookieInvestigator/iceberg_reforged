declare module 'node:fs' {
  export function readFileSync(path: string | URL, encoding: 'utf8'): string
  export function existsSync(path: string | URL): boolean
  export function readdirSync(
    path: string | URL,
    options?: { withFileTypes?: boolean },
  ): any[]
}

declare module 'node:path' {
  export function resolve(...paths: string[]): string
  export function join(...paths: string[]): string
  export function dirname(p: string): string
}

declare module 'node:url' {
  export function fileURLToPath(url: string | URL): string
}

declare const process: {
  cwd(): string
  env: Record<string, string | undefined>
}
