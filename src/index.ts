import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

export interface SecureTokenManagerOptions {
  /** Max retry attempts for transient errors (default: 3) */
  maxRetries?: number;
  /** Base delay in ms between retries, multiplied by attempt number (default: 100) */
  retryDelay?: number;
  /** iOS Keychain accessibility level (default: AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY) */
  keychainAccessible?: number;
}

const defaults: Required<SecureTokenManagerOptions> = {
  maxRetries: 3,
  retryDelay: 100,
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

let options = { ...defaults };

/**
 * Configure the secure token manager.
 * Call once at app startup. Subsequent calls merge with existing config.
 */
export function configure(opts: SecureTokenManagerOptions): void {
  options = { ...options, ...opts };
}

function getKeychainOptions(): Record<string, any> {
  if (Platform.OS === 'ios') {
    return { keychainAccessible: options.keychainAccessible };
  }
  return {};
}

/**
 * Check if an error is a retryable iOS Keychain error.
 * "User interaction is not allowed" occurs when accessing
 * the Keychain while the device is locked or during background execution.
 */
function isRetryableError(error: any): boolean {
  const msg = error?.message || '';
  return (
    msg.includes('User interaction is not allowed') ||
    msg.includes('user interaction') ||
    msg.includes('keychain')
  );
}

/**
 * Check if an error is an Android Keystore encryption failure.
 * This happens on some Android devices when the Keystore encryption
 * key becomes corrupted. Deleting the key and retrying forces the
 * Keystore to create a fresh encryption key.
 */
function isAndroidEncryptionError(error: any): boolean {
  if (Platform.OS !== 'android') return false;
  const msg = error?.message || '';
  return (
    msg.includes('Could not encrypt') ||
    msg.includes('Could not decrypt') ||
    msg.includes('keychain') ||
    msg.includes('Keystore') ||
    msg.includes('has been rejected')
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Safely get an item from SecureStore with retry logic.
 * Handles iOS "User interaction is not allowed" and Android Keystore errors.
 * Returns null on failure instead of throwing.
 */
export async function getSecureItem(key: string): Promise<string | null> {
  for (let attempt = 1; attempt <= options.maxRetries; attempt++) {
    try {
      return await SecureStore.getItemAsync(key, getKeychainOptions());
    } catch (error: any) {
      if (isAndroidEncryptionError(error) && attempt < options.maxRetries) {
        console.warn(`[SecureTokenManager] Android decryption error for "${key}" (attempt ${attempt}), retrying`);
        await sleep(options.retryDelay * attempt);
        continue;
      }

      if (isRetryableError(error) && attempt < options.maxRetries) {
        console.warn(`[SecureTokenManager] Retry ${attempt}/${options.maxRetries} for "${key}"`);
        await sleep(options.retryDelay * attempt);
        continue;
      }

      console.error(`[SecureTokenManager] Failed to get "${key}" after ${attempt} attempts:`, error.message);
      return null;
    }
  }

  return null;
}

/**
 * Safely set an item in SecureStore with retry logic.
 * Handles Android Keystore encryption failures by deleting the corrupted
 * key and retrying, which forces the Keystore to create a fresh encryption key.
 * Returns true on success, false on failure.
 */
export async function setSecureItem(key: string, value: string): Promise<boolean> {
  for (let attempt = 1; attempt <= options.maxRetries; attempt++) {
    try {
      await SecureStore.setItemAsync(key, value, getKeychainOptions());
      return true;
    } catch (error: any) {
      if (isAndroidEncryptionError(error)) {
        console.warn(`[SecureTokenManager] Android encryption error for "${key}" (attempt ${attempt}), clearing and retrying`);
        try { await SecureStore.deleteItemAsync(key); } catch {}
        await sleep(options.retryDelay * attempt);
        continue;
      }

      if (isRetryableError(error) && attempt < options.maxRetries) {
        console.warn(`[SecureTokenManager] Retry ${attempt}/${options.maxRetries} for "${key}"`);
        await sleep(options.retryDelay * attempt);
        continue;
      }

      console.error(`[SecureTokenManager] Failed to set "${key}" after ${attempt} attempts:`, error.message);
      return false;
    }
  }

  return false;
}

/**
 * Safely delete an item from SecureStore.
 * Returns true even on failure since the goal is to remove the item.
 */
export async function deleteSecureItem(key: string): Promise<boolean> {
  try {
    await SecureStore.deleteItemAsync(key);
    return true;
  } catch (error: any) {
    console.error(`[SecureTokenManager] Failed to delete "${key}":`, error.message);
    return true;
  }
}
