export type UserRole = 'admin' | 'editor' | 'viewer';

export interface UserProfile {
  uid: string;
  displayName: string | null;
  email: string | null;
  photoURL: string | null;
  role: UserRole;
}

export interface Folder {
  id: string;
  name: string;
  ownerId: string;
  parentId?: string;
  createdAt: any;
  updatedAt: any;
}

export interface DocumentMetadata {
  id: string;
  name: string;
  type: string;
  size: number;
  tags: string[];
  ownerId: string;
  folderId?: string;
  summary?: string;
  downloadUrl?: string; // URL to download the actual file
  storagePath?: string; // Path in Firebase Storage
  createdAt: any;
  updatedAt: any;
}
