// SPDX-License-Identifier: Apache-2.0
//
// Minimal ambient declarations for the File System Access API surfaces the map-key save uses.
// TypeScript 5.9's `lib.dom` ships `FileSystemFileHandle` and `FileSystemWritableFileStream` but
// NOT the save picker, the permission methods, or the permission descriptor, and this app adds no
// package for them. Every member is optional: a browser without the API must simply not have it,
// which is exactly what `canPickSaveFile()` tests at runtime.

interface FileSystemHandlePermissionDescriptor {
  mode?: 'read' | 'readwrite';
}

interface FileSystemHandle {
  queryPermission?(descriptor?: FileSystemHandlePermissionDescriptor): Promise<PermissionState>;
  requestPermission?(descriptor?: FileSystemHandlePermissionDescriptor): Promise<PermissionState>;
}

interface SaveFilePickerType {
  description?: string;
  accept: Record<string, string[]>;
}

interface SaveFilePickerOptions {
  suggestedName?: string;
  types?: SaveFilePickerType[];
}

interface Window {
  showSaveFilePicker?(options?: SaveFilePickerOptions): Promise<FileSystemFileHandle>;
}
