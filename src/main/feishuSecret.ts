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
    const { result } = await safeStorage.decryptStringAsync(Buffer.from(encoded, 'base64'))
    return result
  }
}