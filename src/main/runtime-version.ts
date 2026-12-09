import { version } from '../../package.json'

/** Single source of truth for the packaged app version; never duplicate it in source files. */
export const JIMO_APP_VERSION: string = version
