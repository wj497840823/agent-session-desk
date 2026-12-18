import { safeStorage } from 'electron'
import type { SecretCipher } from './feishuConfig'

export const electronSecretCipher: SecretCipher = {
  async available() {
    return safeStorage.isAsyncEncryptionAvailable()
  },
  async encrypt(plain: string) {
    return (await safeStorage.encryptStringAsync(plain)).toString('base64')
  },
  async decrypt(encoded: string) {
    // v1 stores a single ciphertext; key-rotation migration is deferred and the next Secret save re-encrypts.
    // `shouldReEncrypt` from decryptStringAsync is intentionally ignored until that migration exists.
    const { result } = await safeStorage.decryptStringAsync(Buffer.from(encoded, 'base64'))
    return result
  }
}
