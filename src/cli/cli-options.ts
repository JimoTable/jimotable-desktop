export interface ParsedCliOptions {
  lan: boolean
  json: boolean
  help: boolean
  port?: number
  dataDir?: string
}

function parsePort(value: string): number {
  if (!/^\d+$/.test(value)) {
    throw new Error('--port requires an integer')
  }
  return Number(value)
}

function requireNextValue(args: string[], index: number, option: string): string {
  const value = args[index + 1]
  if (!value || value.startsWith('-')) {
    throw new Error(`${option} requires a value`)
  }
  return value
}

/** Parses CLI flags, including `--option=value`, without swallowing the next flag as a value. */
export function parseCliOptions(args: string[]): ParsedCliOptions {
  const options: ParsedCliOptions = { lan: false, json: false, help: false }
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index] as string
    if (argument === '--lan') {
      options.lan = true
    } else if (argument === '--json') {
      options.json = true
    } else if (argument === '--help' || argument === '-h') {
      options.help = true
    } else if (argument.startsWith('--port=')) {
      options.port = parsePort(argument.slice('--port='.length))
    } else if (argument === '--port') {
      options.port = parsePort(requireNextValue(args, index, '--port'))
      index += 1
    } else if (argument.startsWith('--data-dir=')) {
      const value = argument.slice('--data-dir='.length)
      if (value.length === 0) {
        throw new Error('--data-dir requires a value')
      }
      options.dataDir = value
    } else if (argument === '--data-dir') {
      options.dataDir = requireNextValue(args, index, '--data-dir')
      index += 1
    } else {
      throw new Error(`Unknown option: ${argument}`)
    }
  }
  return options
}
