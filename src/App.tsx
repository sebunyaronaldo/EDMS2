/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo } from 'react';
import { 
  FileText, 
  Search, 
  Plus, 
  Filter, 
  MoreVertical, 
  Download, 
  Trash2, 
  Folder as FolderIcon, 
  Tag as TagIcon, 
  Clock, 
  User as UserIcon,
  LogOut,
  ChevronRight,
  Info,
  Sparkles,
  Loader2,
  File,
  Menu,
  X
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  signInWithPopup, 
  GoogleAuthProvider, 
  signOut, 
  onAuthStateChanged,
  User
} from 'firebase/auth';
import { 
  collection, 
  query, 
  where, 
  orderBy, 
  onSnapshot, 
  addDoc, 
  deleteDoc, 
  doc, 
  updateDoc,
  serverTimestamp,
  getDocFromServer
} from 'firebase/firestore';
import { 
  ref, 
  uploadBytesResumable, 
  getDownloadURL, 
  deleteObject 
} from 'firebase/storage';
import { format } from 'date-fns';

import { auth, db, storage } from './lib/firebase';
import { cn, formatBytes } from './lib/utils';
import { DocumentMetadata, Folder, UserProfile as AppUserProfile, UserRole } from './types';
import { summarizeDocument } from './lib/gemini';
import { getDoc, setDoc } from 'firebase/firestore';

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<AppUserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [documents, setDocuments] = useState<DocumentMetadata[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDoc, setSelectedDoc] = useState<DocumentMetadata | null>(null);
  const [isSidebarOpen, setSidebarOpen] = useState(true);
  const [activeCategory, setActiveCategory] = useState<string>('All');
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [summarizingId, setSummarizingId] = useState<string | null>(null);
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [isAdminPanel, setIsAdminPanel] = useState(false);
  const [allUsers, setAllUsers] = useState<AppUserProfile[]>([]);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  // Auth & Profile Listener
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (u) => {
      setUser(u);
      if (u) {
        const userDocRef = doc(db, 'users', u.uid);
        const userDocSnap = await getDoc(userDocRef);
        
        if (userDocSnap.exists()) {
          setProfile({ uid: u.uid, ...userDocSnap.data() } as AppUserProfile);
        } else {
          // Create default profile for first-time login
          const newProfile: Omit<AppUserProfile, 'uid'> = {
            displayName: u.displayName,
            email: u.email,
            photoURL: u.photoURL,
            role: 'viewer', // Default role
          };
          await setDoc(userDocRef, { ...newProfile, createdAt: serverTimestamp() });
          setProfile({ uid: u.uid, ...newProfile } as AppUserProfile);
        }
      } else {
        setProfile(null);
      }
      setLoading(false);
    });
    
    // Test Firestore connection on boot as per guidelines
    const testConnection = async () => {
      try {
        await getDocFromServer(doc(db, 'test', 'connection'));
      } catch (error: any) {
        if (error.message?.includes('offline')) {
          console.error("Please check your Firebase configuration.");
        }
      }
    };
    testConnection();

    return () => unsubscribe();
  }, []);

  // Fetch Folders
  useEffect(() => {
    if (!user) {
      setFolders([]);
      return;
    }

    const q = query(
      collection(db, 'folders'),
      where('ownerId', '==', user.uid),
      orderBy('createdAt', 'desc')
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const folderList = snapshot.docs.map(d => ({
        id: d.id,
        ...d.data()
      })) as Folder[];
      setFolders(folderList);
    });

    return () => unsubscribe();
  }, [user]);

  // Fetch Documents
  useEffect(() => {
    if (!user) {
      setDocuments([]);
      return;
    }

    let q;
    if (activeCategory === 'All') {
      // If we are in "All", we might want to see root docs or all docs.
      // Let's say "All" shows everything regardless of folder for searching.
      q = query(
        collection(db, 'documents'),
        where('ownerId', '==', user.uid),
        orderBy('createdAt', 'desc')
      );
    } else {
      q = query(
        collection(db, 'documents'),
        where('ownerId', '==', user.uid),
        where('tags', 'array-contains', activeCategory),
        orderBy('createdAt', 'desc')
      );
    }

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const docs = snapshot.docs.map(d => ({
        id: d.id,
        ...d.data()
      })) as DocumentMetadata[];
      setDocuments(docs);
    });

    return () => unsubscribe();
  }, [user, activeCategory]);

  // Fetch All Users for Admin
  useEffect(() => {
    if (!profile || profile.role !== 'admin') {
      setAllUsers([]);
      return;
    }

    const q = collection(db, 'users');
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const uList = snapshot.docs.map(d => ({
        uid: d.id,
        ...d.data()
      })) as AppUserProfile[];
      setAllUsers(uList);
    });

    return () => unsubscribe();
  }, [profile]);

  const handleLogin = async () => {
    try {
      const provider = new GoogleAuthProvider();
      await signInWithPopup(auth, provider);
    } catch (error) {
      console.error("Login failed", error);
    }
  };

  const handleLogout = () => signOut(auth);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !user || !profile) return;
    
    // RBAC: Only Editor or Admin can upload
    if (profile.role === 'viewer') {
      alert("You don't have permission to upload documents.");
      return;
    }

    setIsUploading(true);
    setUploadProgress(0);

    const storagePath = `users/${user.uid}/documents/${Date.now()}_${file.name}`;
    const storageRef = ref(storage, storagePath);
    const uploadTask = uploadBytesResumable(storageRef, file);

    uploadTask.on(
      'state_changed',
      (snapshot) => {
        const progress = (snapshot.bytesTransferred / snapshot.totalBytes) * 100;
        setUploadProgress(progress);
      },
      (error) => {
        console.error("Upload failed", error);
        setIsUploading(false);
        setUploadProgress(null);
      },
      async () => {
        const downloadUrl = await getDownloadURL(uploadTask.snapshot.ref);
        
        // Simple tag extraction from file type
        const extension = file.name.split('.').pop() || '';
        const tags = [extension.toUpperCase(), 'Uploaded'];

        try {
          await addDoc(collection(db, 'documents'), {
            name: file.name,
            type: extension.toLowerCase(),
            size: file.size,
            tags,
            ownerId: user.uid,
            folderId: currentFolderId, // Associate with current folder
            downloadUrl,
            storagePath,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          console.error("Firestore save failed", error);
        } finally {
          setIsUploading(false);
          setUploadProgress(null);
          if (fileInputRef.current) fileInputRef.current.value = '';
        }
      }
    );
  };

  const handleCreateFolder = async () => {
    if (!newFolderName.trim() || !user || !profile) return;
    
    // RBAC check
    if (profile.role === 'viewer') {
      alert("You don't have permission to create folders.");
      return;
    }

    try {
      await addDoc(collection(db, 'folders'), {
        name: newFolderName.trim(),
        ownerId: user.uid,
        parentId: currentFolderId, // Can support nested folders
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setNewFolderName('');
      setIsCreatingFolder(false);
    } catch (error) {
      console.error("Folder creation failed", error);
    }
  };

  const handleDeleteFolder = async (folderId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm('Are you sure you want to delete this folder? All documents inside will be orphaned or deleted. (Documents will be orphaned in this version)')) return;
    
    // RBAC: Only Owner (implied by write rules) or Admin can delete
    try {
      await deleteDoc(doc(db, 'folders', folderId));
      if (currentFolderId === folderId) setCurrentFolderId(null);
    } catch (error) {
      console.error("Delete folder failed", error);
    }
  };
  
  const handleUpdateRole = async (targetUid: string, newRole: UserRole) => {
    if (!profile || profile.role !== 'admin') {
      alert("Only admins can change roles.");
      return;
    }
    try {
      await updateDoc(doc(db, 'users', targetUid), { role: newRole });
    } catch (error) {
      console.error("Failed to update role", error);
    }
  };

  const handleDelete = async (docData: DocumentMetadata, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm('Are you sure you want to delete this document?')) return;
    try {
      // Delete from storage if path exists
      if (docData.storagePath) {
        const storageRef = ref(storage, docData.storagePath);
        await deleteObject(storageRef).catch(err => console.warn("Storage deletion failed", err));
      }
      
      // Delete from Firestore
      await deleteDoc(doc(db, 'documents', docData.id));
      
      if (selectedDoc?.id === docData.id) setSelectedDoc(null);
    } catch (error) {
      console.error("Delete failed", error);
    }
  };

  const handleDownload = (doc: DocumentMetadata) => {
    if (doc.downloadUrl) {
      window.open(doc.downloadUrl, '_blank');
    } else {
      alert("No download URL available for this document.");
    }
  };

  const handleSummarize = async (id: string, name: string, type: string) => {
    setSummarizingId(id);
    try {
      const summary = await summarizeDocument(name, type);
      await updateDoc(doc(db, 'documents', id), {
        summary,
        updatedAt: serverTimestamp()
      });
      if (selectedDoc?.id === id) {
        setSelectedDoc(prev => prev ? { ...prev, summary } : null);
      }
    } catch (error) {
      console.error("Summary failed", error);
    } finally {
      setSummarizingId(null);
    }
  };

  const filteredFolders = useMemo(() => {
    return folders.filter(f => {
      const matchesSearch = f.name.toLowerCase().includes(searchQuery.toLowerCase());
      if (searchQuery) return matchesSearch;
      return f.parentId === (currentFolderId || null);
    });
  }, [folders, searchQuery, currentFolderId]);

  const filteredDocuments = useMemo(() => {
    return documents.filter(doc => {
      const matchesSearch = doc.name.toLowerCase().includes(searchQuery.toLowerCase()) || 
                          doc.tags.some(t => t.toLowerCase().includes(searchQuery.toLowerCase()));
      const matchesCategory = activeCategory === 'All' || doc.tags.includes(activeCategory);
      
      if (!matchesSearch || !matchesCategory) return false;
      
      if (searchQuery || activeCategory !== 'All') return true;
      return doc.folderId === (currentFolderId || undefined);
    });
  }, [documents, searchQuery, activeCategory, currentFolderId]);

  const categories = ['All', ...Array.from(new Set(documents.flatMap(d => d.tags)))];

  if (loading) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-bg-main">
        <Loader2 className="w-8 h-8 animate-spin text-text-primary" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="h-screen w-screen bg-bg-main flex flex-col items-center justify-center p-4">
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="max-w-md w-full bg-bg-surface border border-border-theme p-8 rounded-2xl shadow-2xl"
        >
          <div className="flex items-center gap-3 mb-6">
            <div className="p-3 bg-text-primary text-bg-main rounded-xl">
              <FileText size={32} />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-text-primary">DocuFlow</h1>
              <p className="text-xs text-text-subtle font-mono uppercase tracking-widest">Enterprise EDMS</p>
            </div>
          </div>
          
          <h2 className="text-xl font-medium mb-4 text-text-muted italic">Welcome</h2>
          <p className="text-text-subtle mb-8 leading-relaxed text-sm">
            Access your secure document vault. Organize, search, and manage your digital assets with AI-powered insights.
          </p>
          
          <button 
            onClick={handleLogin}
            className="w-full flex items-center justify-center gap-3 bg-text-primary text-bg-main py-4 px-6 rounded-xl hover:bg-text-muted transition-all font-bold text-sm tracking-wide"
          >
            <UserIcon size={20} />
            <span>Sign in with Google</span>
            <ChevronRight size={18} />
          </button>

          <div className="mt-8 pt-6 border-t border-border-theme flex justify-between text-[10px] uppercase tracking-widest text-text-subtle font-mono">
            <span>Encrypted Node</span>
            <span>SECURE_v1</span>
          </div>
        </motion.div>
      </div>
    );
  }

  return (
    <div className="h-screen w-screen bg-bg-main text-text-primary flex overflow-hidden font-sans selection:bg-text-primary selection:text-bg-main">
      {/* Sidebar */}
      <motion.aside 
        initial={false}
        animate={{ width: isSidebarOpen ? 280 : 0, opacity: isSidebarOpen ? 1 : 0 }}
        className="bg-bg-surface border-r border-border-theme flex flex-col"
      >
        <div className="p-6 border-b border-border-theme flex items-center gap-3">
          <div className="p-2 bg-text-primary text-bg-main rounded-sm">
            <FileText size={20} />
          </div>
          <span className="font-bold tracking-tight text-lg text-text-primary">DocuFlow</span>
        </div>

        <nav className="flex-1 p-4 overflow-y-auto">
          <div className="mb-8">
            <h3 className="text-[11px] font-mono uppercase tracking-[0.2em] text-text-subtle italic mb-4 px-2">Navigation</h3>
            <button 
              onClick={() => { setActiveCategory('All'); setCurrentFolderId(null); setIsAdminPanel(false); }}
              className={cn(
                "w-full flex items-center gap-3 px-3 py-2.5 transition-all text-sm group rounded-lg",
                (activeCategory === 'All' && !currentFolderId && !isAdminPanel) ? "bg-border-theme text-text-primary" : "text-text-muted hover:bg-bg-card hover:text-text-primary"
              )}
            >
              <FolderIcon size={18} />
              <span>All Documents</span>
            </button>

            {profile?.role === 'admin' && (
              <button 
                onClick={() => setIsAdminPanel(true)}
                className={cn(
                  "w-full flex items-center gap-3 px-3 py-2.5 transition-all text-sm group rounded-lg mt-1 text-red-400",
                  isAdminPanel ? "bg-red-500/10 text-red-400" : "hover:bg-bg-card"
                )}
              >
                <UserIcon size={18} />
                <span>Admin Panel</span>
              </button>
            )}
          </div>

          <div>
            <h3 className="text-[11px] font-mono uppercase tracking-[0.2em] text-text-subtle italic mb-4 px-2 tracking-widest">Categories</h3>
            <div className="space-y-1">
              {categories.filter(c => c !== 'All').map(category => (
                <button 
                  key={category}
                  onClick={() => setActiveCategory(category)}
                  className={cn(
                    "w-full flex items-center gap-3 px-3 py-2.5 transition-all text-sm rounded-lg",
                    activeCategory === category ? "bg-border-theme text-text-primary" : "text-text-muted hover:bg-bg-card hover:text-text-primary"
                  )}
                >
                  <TagIcon size={16} />
                  <span>{category}</span>
                </button>
              ))}
            </div>
          </div>
        </nav>

        <div className="p-4 border-t border-border-theme">
          <div className="flex items-center gap-3 p-2">
            {user.photoURL ? (
              <img src={user.photoURL} referrerPolicy="no-referrer" alt={user.displayName || ''} className="w-8 h-8 rounded-full grayscale border border-border-theme" />
            ) : (
              <div className="w-8 h-8 bg-bg-card border border-border-theme flex items-center justify-center rounded-full">
                <UserIcon size={16} />
              </div>
            )}
            <div className="flex-1 overflow-hidden">
              <p className="text-xs font-bold truncate text-text-primary">{user.displayName}</p>
              <div className="flex items-center gap-1.5">
                <span className={cn(
                  "px-1.5 py-0.5 rounded-[4px] text-[8px] font-bold uppercase tracking-wider",
                  profile?.role === 'admin' ? "bg-red-500/20 text-red-400 border border-red-500/30" :
                  profile?.role === 'editor' ? "bg-blue-500/20 text-blue-400 border border-blue-500/30" :
                  "bg-bg-card text-text-subtle border border-border-theme"
                )}>
                  {profile?.role || 'Guest'}
                </span>
                <p className="text-[9px] text-text-subtle truncate">{user.email}</p>
              </div>
            </div>
            <button onClick={handleLogout} className="p-1 hover:bg-bg-card rounded transition-colors text-text-subtle hover:text-text-primary">
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </motion.aside>

      {/* Main Content */}
      <main className="flex-1 flex flex-col overflow-hidden min-w-0 bg-bg-main">
        {/* Topbar */}
        <header className="h-16 bg-bg-surface border-b border-border-theme flex items-center justify-between px-8 z-10">
          <div className="flex items-center gap-6 flex-1 max-w-2xl">
            <button 
              onClick={() => setSidebarOpen(!isSidebarOpen)}
              className="p-2 hover:bg-bg-card transition-colors rounded-lg text-text-muted hover:text-text-primary"
            >
              {isSidebarOpen ? <X size={18} /> : <Menu size={18} />}
            </button>
            <div className="relative flex-1 group">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-text-subtle group-focus-within:text-text-primary transition-colors" size={16} />
              <input 
                type="text" 
                placeholder="Search documents, tags, content..."
                className="w-full bg-bg-card border border-border-theme focus:border-text-muted text-text-primary pl-10 pr-4 py-2 text-sm transition-all rounded-lg outline-none"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
          </div>

          <div className="flex items-center gap-4">
             <div className="text-text-subtle text-xs pr-4 border-r border-border-theme hidden sm:block">
               {format(new Date(), 'MMM dd, yyyy')}
             </div>
            
            {profile?.role !== 'viewer' && (
              <button 
                onClick={() => setIsCreatingFolder(true)}
                className="p-2 hover:bg-bg-card rounded-lg text-text-subtle hover:text-text-primary transition-colors border border-transparent hover:border-border-theme"
                title="Create Folder"
              >
                <FolderIcon size={18} />
              </button>
            )}

            <input 
              type="file" 
              ref={fileInputRef} 
              onChange={handleFileUpload} 
              className="hidden" 
            />
            <button 
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploading || profile?.role === 'viewer'}
              className="flex items-center gap-2 bg-text-primary text-bg-main px-4 py-2 rounded-lg text-sm font-semibold hover:bg-text-muted transition-all disabled:opacity-50 relative overflow-hidden"
            >
              {isUploading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{uploadProgress !== null ? `${Math.round(uploadProgress)}%` : 'Uploading...'}</span>
                  {uploadProgress !== null && (
                    <div 
                      className="absolute bottom-0 left-0 h-1 bg-bg-main/30 transition-all duration-300" 
                      style={{ width: `${uploadProgress}%` }}
                    />
                  )}
                </>
              ) : (
                <>
                  <Plus size={18} />
                  <span>New Document</span>
                </>
              )}
            </button>
          </div>
        </header>

        {/* Data Table Area */}
        <div className="flex-1 overflow-auto p-8">
          {isAdminPanel ? (
            <div className="max-w-4xl mx-auto">
              <div className="mb-8">
                <h2 className="text-2xl font-bold tracking-tight text-text-primary mb-2">User Permissions Console</h2>
                <p className="text-xs text-text-subtle font-mono uppercase tracking-widest">Master Control Unit • {allUsers.length} Active Profiles</p>
              </div>

              <div className="bg-bg-surface border border-border-theme rounded-xl overflow-hidden divide-y divide-border-theme">
                {allUsers.map((u) => (
                  <div key={u.uid} className="p-6 flex items-center justify-between group hover:bg-bg-card transition-colors">
                    <div className="flex items-center gap-4">
                      {u.photoURL ? (
                        <img src={u.photoURL} referrerPolicy="no-referrer" alt="" className="w-10 h-10 rounded-full border border-border-theme grayscale group-hover:grayscale-0 transition-all" />
                      ) : (
                        <div className="w-10 h-10 bg-bg-card border border-border-theme rounded-full flex items-center justify-center text-text-subtle">
                          <UserIcon size={20} />
                        </div>
                      )}
                      <div>
                        <p className="text-sm font-bold text-text-primary">{u.displayName || 'Unnamed User'}</p>
                        <p className="text-[10px] text-text-subtle font-mono">{u.email}</p>
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      {(['viewer', 'editor', 'admin'] as UserRole[]).map((r) => (
                        <button
                          key={r}
                          onClick={() => handleUpdateRole(u.uid, r)}
                          disabled={u.uid === user?.uid} // Don't demote self easily
                          className={cn(
                            "px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest rounded-lg border transition-all",
                            u.role === r 
                              ? "bg-text-primary text-bg-main border-text-primary" 
                              : "border-border-theme text-text-subtle hover:border-text-muted hover:text-text-primary"
                          )}
                        >
                          {r}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <>
              <div className="mb-8">
                <div className="flex items-center gap-3 mb-2">
              {currentFolderId && (
                <button 
                  onClick={() => setCurrentFolderId(null)}
                  className="p-1 hover:bg-bg-card rounded-md text-text-subtle hover:text-text-primary transition-colors"
                >
                  <ChevronRight size={18} className="rotate-180" />
                </button>
              )}
              <h2 className="text-2xl font-bold tracking-tight text-text-primary">
                {activeCategory !== 'All' ? activeCategory : (currentFolderId ? folders.find(f => f.id === currentFolderId)?.name : 'Recent Documents')}
              </h2>
            </div>
            <div className="flex items-center gap-4 text-[10px] font-mono text-text-subtle uppercase tracking-widest">
              <span>{filteredFolders.length} folders</span>
              <span>•</span>
              <span>{filteredDocuments.length} documents</span>
              <Filter size={14} />
            </div>
          </div>

          <AnimatePresence>
            {isCreatingFolder && (
              <motion.div 
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.95 }}
                className="mb-6 bg-bg-surface border border-border-theme p-4 rounded-xl flex items-center gap-4"
              >
                <FolderIcon className="text-text-subtle" size={20} />
                <input 
                  autoFocus
                  type="text"
                  placeholder="Folder Name"
                  className="bg-transparent border-none outline-none text-text-primary text-sm flex-1"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleCreateFolder()}
                />
                <div className="flex gap-2">
                  <button onClick={() => setIsCreatingFolder(false)} className="px-3 py-1.5 text-xs text-text-subtle hover:text-text-primary transition-colors">Cancel</button>
                  <button onClick={handleCreateFolder} className="bg-text-primary text-bg-main px-4 py-1.5 text-xs font-bold rounded-lg hover:bg-text-muted transition-all">Create</button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <div className="bg-bg-surface border border-border-theme rounded-xl overflow-hidden">
            {/* Table Header */}
            <div className="grid grid-cols-[40px_2fr_1fr_1fr_1fr_80px] px-6 py-4 border-b border-border-theme bg-bg-surface/50 font-mono text-[10px] uppercase tracking-wider text-text-subtle">
              <div className="flex items-center"><FolderIcon size={14} /></div>
              <div>Name</div>
              <div>Category</div>
              <div>Size</div>
              <div>Modified</div>
              <div className="text-right pr-4">Action</div>
            </div>

            {/* Table Body */}
            <div className="divide-y divide-border-theme">
              {/* Folders List */}
              {filteredFolders.map((folder) => (
                <motion.div 
                  layout
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  key={folder.id}
                  onClick={() => setCurrentFolderId(folder.id)}
                  className="grid grid-cols-[40px_2fr_1fr_1fr_1fr_80px] px-6 py-4 items-center cursor-pointer transition-all hover:bg-bg-card group"
                >
                  <div className="flex text-blue-400/70 group-hover:text-blue-400 transition-colors">
                    <FolderIcon size={18} fill="currentColor" fillOpacity={0.2} />
                  </div>
                  <div className="font-semibold truncate pr-4 text-text-primary text-sm">{folder.name}</div>
                  <div className="text-[10px] uppercase font-mono text-text-subtle tracking-wider">Directory</div>
                  <div className="text-xs text-text-muted">--</div>
                  <div className="text-xs text-text-subtle italic truncate">
                    {folder.createdAt ? format(folder.createdAt.toDate(), 'MMM d, yyyy') : 'Pending'}
                  </div>
                  <div className="flex justify-end pr-4">
                    <button onClick={(e) => handleDeleteFolder(folder.id, e)} className="p-1 text-text-subtle hover:text-red-400 transition-colors">
                      <Trash2 size={16} />
                    </button>
                  </div>
                </motion.div>
              ))}

              {/* Documents List */}
              {filteredDocuments.length > 0 || filteredFolders.length > 0 ? (
                filteredDocuments.map((doc) => (
                  <motion.div 
                    layout
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    key={doc.id}
                    onClick={() => setSelectedDoc(doc)}
                    className={cn(
                      "grid grid-cols-[40px_2fr_1fr_1fr_1fr_80px] px-6 py-4 items-center cursor-pointer transition-all hover:bg-bg-card group",
                      selectedDoc?.id === doc.id && "bg-bg-card"
                    )}
                  >
                    <div className="flex text-text-subtle group-hover:text-text-primary transition-colors">
                      <File size={18} />
                    </div>
                    <div className="font-medium truncate pr-4 text-text-primary text-sm">{doc.name}</div>
                    <div className="flex gap-1 overflow-hidden">
                      {doc.tags.slice(0, 1).map((tag, i) => (
                        <span key={i} className="text-[10px] px-2 py-0.5 rounded-full bg-border-theme text-text-muted whitespace-nowrap uppercase font-semibold">
                          {tag}
                        </span>
                      ))}
                    </div>
                    <div className="text-xs text-text-muted">{formatBytes(doc.size)}</div>
                    <div className="text-xs text-text-subtle italic flex items-center gap-2">
                       {doc.createdAt ? format(doc.createdAt.toDate(), 'MMM d, yyyy') : 'Just now'}
                    </div>
                    <div className="flex justify-end gap-2 pr-4">
                      <button onClick={(e) => handleDelete(doc, e)} className="p-1 text-text-subtle hover:text-red-400 transition-colors">
                        <Trash2 size={16} />
                      </button>
                      <button onClick={(e) => { e.stopPropagation(); handleDownload(doc); }} className="p-1 text-text-subtle hover:text-text-primary transition-colors">
                        <Download size={16} />
                      </button>
                    </div>
                  </motion.div>
                ))
              ) : (
                <div className="py-24 text-center">
                   <p className="text-text-subtle text-sm">No assets found in this vault.</p>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  </main>

      {/* Details Drawer */}
      <AnimatePresence>
        {selectedDoc && (
          <motion.aside 
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            className="w-[450px] bg-bg-surface border-l border-border-theme shadow-2xl flex flex-col z-20"
          >
            <div className="p-6 border-b border-border-theme flex items-center justify-between bg-bg-card/30">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-text-primary text-bg-main rounded-md">
                  <Info size={18} />
                </div>
                <h3 className="font-bold uppercase tracking-widest text-xs text-text-primary">Inspector</h3>
              </div>
              <button 
                onClick={() => setSelectedDoc(null)}
                className="p-2 hover:bg-bg-card transition-colors rounded-full text-text-muted hover:text-text-primary"
              >
                <X size={20} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-8">
              <div className="flex flex-col items-center text-center mb-10">
                <div className="w-20 h-20 bg-bg-card border border-border-theme flex items-center justify-center mb-6 rounded-2xl">
                  <FileText size={40} className="text-text-primary" />
                </div>
                <h3 className="text-xl font-bold mb-2 break-all text-text-primary">{selectedDoc.name}</h3>
                <span className="text-[10px] font-mono uppercase bg-text-primary text-bg-main px-3 py-1 rounded-full font-bold tracking-widest">
                  {selectedDoc.type} System Asset
                </span>
              </div>

              <div className="space-y-8">
                <div>
                  <h4 className="text-[10px] font-mono uppercase text-text-subtle tracking-[0.2em] mb-4 border-b border-border-theme pb-2">Intelligence</h4>
                  <div className="bg-bg-card border border-border-theme rounded-xl p-6 relative overflow-hidden group">
                    <Sparkles className="absolute -right-4 -top-4 text-text-primary/5 w-24 h-24" />
                    <div className="relative z-10">
                      <div className="flex items-center justify-between mb-4">
                         <span className="text-[10px] font-mono uppercase tracking-widest text-text-muted">AI Synthesis</span>
                         <button 
                           onClick={() => handleSummarize(selectedDoc.id, selectedDoc.name, selectedDoc.type)}
                           disabled={summarizingId === selectedDoc.id}
                           className="text-[10px] text-text-subtle hover:text-text-primary transition-colors disabled:opacity-50 underline underline-offset-4"
                         >
                           {summarizingId === selectedDoc.id ? 'Analyzing...' : 'Refresh'}
                         </button>
                      </div>
                      
                      {selectedDoc.summary ? (
                        <p className="text-sm leading-relaxed text-text-muted italic">
                          "{selectedDoc.summary}"
                        </p>
                      ) : (
                        <div className="text-center py-4">
                           <button 
                            onClick={() => handleSummarize(selectedDoc.id, selectedDoc.name, selectedDoc.type)}
                            disabled={summarizingId === selectedDoc.id}
                            className="bg-text-primary text-bg-main px-4 py-2 rounded-lg text-[10px] font-bold uppercase tracking-widest flex items-center gap-2 mx-auto hover:bg-text-muted transition-colors"
                           >
                             {summarizingId === selectedDoc.id ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                             Generate Insights
                           </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <div>
                  <h4 className="text-[10px] font-mono uppercase text-text-subtle tracking-[0.2em] mb-4 border-b border-border-theme pb-2">Properties</h4>
                  <div className="space-y-4 font-mono text-xs">
                    <div className="flex justify-between">
                       <span className="text-text-subtle">Owner UID</span>
                       <span className="text-[10px] truncate max-w-[200px] text-text-muted">{selectedDoc.ownerId}</span>
                    </div>
                    <div className="flex justify-between">
                       <span className="text-text-subtle">Size</span>
                       <span className="text-text-muted">{formatBytes(selectedDoc.size)}</span>
                    </div>
                    <div className="flex justify-between">
                       <span className="text-text-subtle">Created</span>
                       <span className="text-text-muted">{selectedDoc.createdAt ? format(selectedDoc.createdAt.toDate(), 'PPP p') : 'Pending'}</span>
                    </div>
                  </div>
                </div>

                <div>
                  <h4 className="text-[10px] font-mono uppercase text-text-subtle tracking-[0.2em] mb-4 border-b border-border-theme pb-2">Tags</h4>
                  <div className="flex flex-wrap gap-2">
                    {selectedDoc.tags.map((tag, i) => (
                      <span key={i} className="text-[10px] font-bold uppercase border border-border-theme bg-bg-card px-3 py-1 rounded-md text-text-muted hover:text-text-primary hover:border-text-muted transition-all cursor-pointer">
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div className="p-6 border-t border-border-theme grid grid-cols-2 gap-4 bg-bg-card/30">
              <button 
                onClick={() => handleDownload(selectedDoc)}
                className="flex items-center justify-center gap-2 bg-text-primary text-bg-main py-3 rounded-xl font-bold text-xs uppercase tracking-widest hover:bg-text-muted transition-all"
              >
                <Download size={14} />
                Download
              </button>
              <button 
                onClick={(e) => handleDelete(selectedDoc, e as any)}
                className="flex items-center justify-center gap-2 border border-border-theme py-3 rounded-xl font-bold text-xs uppercase tracking-widest text-red-400 hover:bg-red-500/10 transition-all"
              >
                <Trash2 size={14} />
                Purge
              </button>
            </div>
          </motion.aside>
        )}
      </AnimatePresence>
    </div>
  );
}
