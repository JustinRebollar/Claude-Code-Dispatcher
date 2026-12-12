// Import this FIRST in every entry point. stdout belongs to the MCP transport, but
// libraries (transformers.js, onnxruntime, discord.js debug) call console.log freely.
// Route every console method to the logger (stderr + logs/voice.log).
import { format, logger } from './log.js';

const log = logger('console');
console.log = (...a: unknown[]) => log.info(format(...a));
console.info = (...a: unknown[]) => log.info(format(...a));
console.debug = (...a: unknown[]) => log.debug(format(...a));
console.trace = (...a: unknown[]) => log.debug(format(...a));
console.warn = (...a: unknown[]) => log.warn(format(...a));
console.error = (...a: unknown[]) => log.error(format(...a));
