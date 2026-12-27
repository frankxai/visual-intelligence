/** sha256 of a file, read in parts so large videos do not fill memory. */
import crypto from 'node:crypto'
import fs from 'node:fs'

export function hashFile(filePath) {
  const hash = crypto.createHash('sha256')
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  const fd = fs.openSync(filePath, 'r')
  try {
    for (let n; (n = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0;) hash.update(buffer.subarray(0, n))
  } finally { fs.closeSync(fd) }
  return hash.digest('hex')
}
