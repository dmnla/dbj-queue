import { db, storage } from "./firebaseConfig";
import {
  collection,
  doc,
  setDoc,
  updateDoc,
  deleteDoc,
  deleteField,
  onSnapshot,
  query,
  writeBatch,
  getDocs,
  getDoc,
  runTransaction,
  where,
  addDoc,
} from "firebase/firestore";
import {
  cacheGet,
  cacheSet,
  cacheDelete,
  CachedCollection,
} from "./localCache";
// Firebase storage imports removed since we now use Cloudinary

import {
  Ticket,
  MechanicDefinition,
  ServiceDefinition,
  TicketStatus,
  Branch,
  Customer,
  StorageSlot,
  StorageLog,
  StorageRequest,
  flag_type,
} from "../types";
import { DEFAULT_MECHANICS, DEFAULT_SERVICES } from "../constants";

import imageCompression from 'browser-image-compression';

// --- HELPER: FILE UPLOAD (CLOUDINARY) ---
export const archivePhotoToCloud = async (urls: string[], days: number = 60) => {
  if (!db || urls.length === 0) return;
  try {
    const expiry = new Date();
    expiry.setDate(expiry.getDate() + days);
    
    await addDoc(collection(db, "archivedPhotos"), {
      urls,
      deleteAfter: expiry.toISOString(),
      timestamp: new Date().toISOString(),
      type: "follow_up"
    });
  } catch (error) {
    console.error("Failed to archive follow up photo to Firestore (archivedPhotos) gracefully:", error);
  }
};

export const uploadFollowUpScreenshot = async (
  ticket: Ticket,
  file: File
): Promise<string | null> => {
  const cloudName = import.meta.env.VITE_CLOUDINARY_CLOUD_NAME;
  const uploadPreset = import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET;
  const cloudinaryUrl = `https://api.cloudinary.com/v1_1/${cloudName}/image/upload`;

  if (!cloudName || !uploadPreset) {
    console.error("Cloudinary config missing.");
    return null;
  }

  try {
    const config = {
      maxSizeMB: 1,
      maxWidthOrHeight: 1280,
      useWebWorker: true,
    };
    const compressedFile = await imageCompression(file, config);

    const formData = new FormData();
    formData.append('file', compressedFile);
    formData.append('upload_preset', uploadPreset);
    
    // Folder: follow_up/[NAME] - [SEPEDA] - [YYYY/MM/DD]
    // Sanitize folder path inputs to prevent Cloudinary folder creation/naming errors
    const sanitizedCustomer = (ticket.customerName || 'customer').replace(/[^a-zA-Z0-9\s\-_]/g, '').trim();
    const sanitizedUnit = (ticket.unitSepeda || 'unit').replace(/[^a-zA-Z0-9\s\-_]/g, '').trim();
    const dateStr = new Date().toISOString().split('T')[0].split('-').join('/');
    const folderPath = `follow_up/${sanitizedCustomer} - ${sanitizedUnit} - ${dateStr}`;
    formData.append('folder', folderPath);

    const response = await fetch(cloudinaryUrl, {
      method: 'POST',
      body: formData,
    });

    if (response.ok) {
      const data = await response.json();
      const url = data.secure_url;
      // Also archive this for 60 days - wrapped inside try/catch so database errors don't block successful uploads
      try {
        await archivePhotoToCloud([url], 60);
      } catch (archErr) {
        console.error("Failed archiving follow-up photo link, but proceeding because upload succeeded:", archErr);
      }
      return url;
    }
  } catch (err) {
    console.error("Upload error:", err);
  }
  return null;
};

const uploadFilesToStorage = async (
  slotId: string,
  files: File[],
  customerName?: string,
  bikeModel?: string
): Promise<string[]> => {
  const cloudName = import.meta.env.VITE_CLOUDINARY_CLOUD_NAME;
  const uploadPreset = import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET;

  if (!cloudName || !uploadPreset) {
    throw new Error("Missing Cloudinary configuration (VITE_CLOUDINARY_CLOUD_NAME & VITE_CLOUDINARY_UPLOAD_PRESET). Tolong pastikan environment variable ini terisi di Vercel.");
  }

  const cloudinaryUrl = `https://api.cloudinary.com/v1_1/${cloudName}/image/upload`;
  const urls: string[] = [];

  for (const file of files) {
    let fileToUpload = file;
    
    // Compress image
    if (file.type.startsWith('image/')) {
      try {
        const options = {
          maxSizeMB: 2,
          maxWidthOrHeight: 1920,
          useWebWorker: true,
        };
        fileToUpload = await imageCompression(file, options);
      } catch (error) {
        console.error("Error compressing image, proceeding with original:", error);
      }
    }

    const formData = new FormData();
    formData.append('file', fileToUpload);
    formData.append('upload_preset', uploadPreset);
    
    // Organize in folders: storage_photos/A-01/NAME - BIKE
    let folderPath = `storage_photos/${slotId}`;
    if (customerName && bikeModel) {
      const sanitizedCust = customerName.replace(/[^a-zA-Z0-9\s\-_]/g, '').trim();
      const sanitizedBike = bikeModel.replace(/[^a-zA-Z0-9\s\-_]/g, '').trim();
      folderPath += `/${sanitizedCust || 'customer'} - ${sanitizedBike || 'bike'}`;
    }
    formData.append('folder', folderPath);

    const response = await fetch(cloudinaryUrl, {
      method: 'POST',
      body: formData,
    });

    if (!response.ok) {
      const errText = await response.text();
      console.error("Cloudinary upload failed:", errText);
      throw new Error(`Cloudinary upload failed: ${response.statusText}`);
    }

    const data = await response.json();
    urls.push(data.secure_url);
  }
  return urls;
};

// --- HELPER: ARCHIVE PHOTOS ---
const archiveStoragePhotos = async (
  slotId: string,
  storageTicketId: string | undefined,
  urls: string[] | undefined,
) => {
  if (!urls || urls.length === 0 || !db) return;
  try {
    const checkoutDate = new Date();
    const expiryDate = new Date(checkoutDate);
    expiryDate.setDate(expiryDate.getDate() + 60);

    const archiveDoc = doc(collection(db, "archivedPhotos"));
    await setDoc(archiveDoc, {
      slotId,
      storageTicketId,
      urls,
      checkoutDate: checkoutDate.toISOString(),
      deleteAfter: expiryDate.toISOString(),
      notes:
        "These photos should be cleaned up after deleteAfter date by a CRON or admin task.",
    });
  } catch (err) {
    console.error("Failed to archive storage photos to Firestore gracefully:", err);
  }
};

// --- HELPER: SEED FIRESTORE DEFAULTS ---
const seedFirestoreDefaults = async () => {
  if (!db) return;

  try {
    const servicesSnap = await getDocs(collection(db, "services"));
    if (servicesSnap.empty) {
      const batch = writeBatch(db);
      DEFAULT_SERVICES.forEach((s) => batch.set(doc(db, "services", s.id), s));
      await batch.commit();
      console.log("Seeded Services");
    }

    const mechanicsSnap = await getDocs(collection(db, "mechanics"));
    if (mechanicsSnap.empty) {
      const batch = writeBatch(db);
      DEFAULT_MECHANICS.forEach((m) =>
        batch.set(doc(db, "mechanics", m.id), m),
      );
      await batch.commit();
      console.log("Seeded Mechanics");
    }
  } catch (e) {
    console.error("Error seeding defaults:", e);
  }
};

// --- HELPER: SANITIZE FOR FIRESTORE ---
const sanitizePayload = (obj: any): any => {
  return JSON.parse(
    JSON.stringify(obj, (key, value) => {
      if (value === undefined) return null;
      return value;
    }),
  );
};

// --- CACHE & SYNC CONSTANTS ---
const MASTER_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours for mechanics & services
const CUSTOMERS_FULL_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours before full customer re-sync
const TICKETS_FULL_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days before full branch ticket re-sync
const DELTA_OVERLAP_MS = 2 * 60 * 1000; // 2-minute clock-skew safety overlap

const CACHE_KEYS = {
  ticketsBranch: (branch: Branch) => `tickets_branch_${branch}`,
  mechanics: "mechanics_all",
  services: "services_all",
  customers: "customers_all",
  ignoredDealpos: "ignored_dealpos_all",
};

// --- LOCAL MUTATION BUS (keeps historical views fresh with 0 extra reads) ---
type LocalTicketMutationListener = (
  ticketId: string,
  patch: Record<string, any>,
) => void;
const localTicketMutationListeners = new Set<LocalTicketMutationListener>();

export const subscribeLocalTicketMutations = (
  listener: LocalTicketMutationListener,
) => {
  localTicketMutationListeners.add(listener);
  return () => {
    localTicketMutationListeners.delete(listener);
  };
};

const applyPatchToTicket = (ticket: Ticket, patch: Record<string, any>): Ticket => {
  const next: any = {
    ...ticket,
    timestamps: { ...(ticket.timestamps || {}) },
  };
  for (const [key, value] of Object.entries(patch)) {
    if (key.startsWith("timestamps.")) {
      const subKey = key.slice("timestamps.".length);
      next.timestamps[subKey] = value;
    } else if (value === "__DELETE_FIELD__") {
      delete next[key];
    } else {
      next[key] = value;
    }
  }
  return next as Ticket;
};

const emitLocalTicketMutation = (
  ticketId: string,
  patch: Record<string, any>,
) => {
  localTicketMutationListeners.forEach((fn) => {
    try {
      fn(ticketId, patch);
    } catch (e) {
      console.error("Local ticket mutation listener error:", e);
    }
  });
  // Also patch cached branch collections in background
  (["mk", "pik"] as Branch[]).forEach(async (b) => {
    const key = CACHE_KEYS.ticketsBranch(b);
    const cached = await cacheGet<CachedCollection<Ticket>>(key);
    if (!cached) return;
    const idx = cached.items.findIndex((t) => t.id === ticketId);
    if (idx !== -1) {
      const nextItems = [...cached.items];
      nextItems[idx] = applyPatchToTicket(nextItems[idx], patch);
      await cacheSet(key, {
        ...cached,
        items: nextItems,
      });
    }
  });
};

const mapTicketDoc = (docSnap: any): Ticket => {
  const data = docSnap.data();
  let followUpResult = data.followUpResult;
  if (followUpResult === "Berhasil") {
    followUpResult = "Selesai";
  }
  const activeTimer =
    data.activeTimer ||
    (data.activeTimerSeconds
      ? formatTimerDDHHMMSS(data.activeTimerSeconds)
      : "00:00:00:00");
  const pauseTimer =
    data.pauseTimer ||
    (data.pauseTimerSeconds
      ? formatTimerDDHHMMSS(data.pauseTimerSeconds)
      : "00:00:00:00");
  return {
    id: docSnap.id,
    ...data,
    followUpResult,
    activeTimer,
    pauseTimer,
  } as Ticket;
};

const sortTicketsDesc = (list: Ticket[]): Ticket[] => {
  return list.sort(
    (a, b) =>
      new Date(b.timestamps?.arrival || 0).getTime() -
      new Date(a.timestamps?.arrival || 0).getTime(),
  );
};

// Silently merge live snapshot tickets into the branch IndexedDB cache if it already exists
const mergeLiveTicketsIntoBranchCache = async (
  branch: Branch,
  liveList: Ticket[],
) => {
  if (liveList.length === 0) return;
  const key = CACHE_KEYS.ticketsBranch(branch);
  const cached = await cacheGet<CachedCollection<Ticket>>(key);
  if (!cached) return;

  const map = new Map<string, Ticket>();
  cached.items.forEach((t) => map.set(t.id, t));
  liveList.forEach((t) => {
    if (t.branch === branch) map.set(t.id, t);
  });

  await cacheSet<CachedCollection<Ticket>>(key, {
    ...cached,
    items: sortTicketsDesc(Array.from(map.values())),
  });
};

// --- OPTIMIZED SCOPED SUBSCRIPTIONS & CACHED FETCHERS ---

/**
 * Real-time subscription scoped ONLY to currently active/open tickets
 * (+ optionally last 36h of status-changed tickets for today's Done/Cancelled KPIs).
 * Uses ONLY single-field Firestore queries -> ZERO composite indexes required.
 */
export const subscribeToLiveTickets = (
  branch: Branch,
  includeRecentCompleted: boolean,
  onUpdate: (tickets: Ticket[]) => void,
) => {
  if (!db) return () => {};

  const activeMap = new Map<string, Ticket>();
  const recentMap = new Map<string, Ticket>();

  const emitMerged = () => {
    const merged = new Map<string, Ticket>();
    recentMap.forEach((t, id) => merged.set(id, t));
    activeMap.forEach((t, id) => merged.set(id, t));
    const list = sortTicketsDesc(Array.from(merged.values()));
    onUpdate(list);
    mergeLiveTicketsIntoBranchCache(branch, list);
  };

  // Query 1: Only open operational statuses (typically 15-60 docs total instead of thousands)
  const openStatuses: TicketStatus[] = includeRecentCompleted
    ? ["waiting", "active", "pending", "ready", "taken"]
    : ["waiting", "active", "pending", "ready"];

  const qOpen = query(
    collection(db, "tickets"),
    where("status", "in", openStatuses),
  );

  const unsubOpen = onSnapshot(
    qOpen,
    (snapshot) => {
      activeMap.clear();
      snapshot.docs.forEach((d) => {
        const ticket = mapTicketDoc(d);
        if (ticket.branch === branch) {
          activeMap.set(ticket.id, ticket);
        }
      });
      emitMerged();
    },
    (error) => console.error("Live open tickets subscription error:", error),
  );

  let unsubRecent = () => {};
  if (includeRecentCompleted) {
    // Query 2: Last 36 hours of status changes (catches all Done & Cancelled today for Dashboard KPIs/Debrief)
    const cutoffIso = new Date(Date.now() - 36 * 60 * 60 * 1000).toISOString();
    const qRecent = query(
      collection(db, "tickets"),
      where("lastStatusChange", ">=", cutoffIso),
    );
    unsubRecent = onSnapshot(
      qRecent,
      (snapshot) => {
        recentMap.clear();
        snapshot.docs.forEach((d) => {
          const ticket = mapTicketDoc(d);
          if (ticket.branch === branch) {
            recentMap.set(ticket.id, ticket);
          }
        });
        emitMerged();
      },
      (error) => console.error("Live recent tickets subscription error:", error),
    );
  }

  return () => {
    unsubOpen();
    unsubRecent();
  };
};

/**
 * Reads cached historical tickets for a branch from IndexedDB (0 Firestore reads).
 */
export const readCachedBranchTickets = async (
  branch: Branch,
): Promise<Ticket[] | null> => {
  const cached = await cacheGet<CachedCollection<Ticket>>(
    CACHE_KEYS.ticketsBranch(branch),
  );
  return cached ? cached.items : null;
};

/**
 * Syncs historical tickets for a single branch using IndexedDB cache + incremental delta queries.
 * - First load (or forceFull / >7 days old): 1 branch-scoped getDocs query (`where("branch", "==", branch)`).
 * - Subsequent loads: 2 tiny single-field delta queries (`updatedAt >= since` & `lastStatusChange >= since`).
 * ZERO composite indexes required.
 */
export const syncBranchTickets = async (
  branch: Branch,
  options?: { forceFull?: boolean },
): Promise<Ticket[]> => {
  if (!db) return [];

  const key = CACHE_KEYS.ticketsBranch(branch);
  const cached = await cacheGet<CachedCollection<Ticket>>(key);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const needsFull =
    Boolean(options?.forceFull) ||
    !cached ||
    !cached.fullSyncedAt ||
    nowMs - new Date(cached.fullSyncedAt).getTime() > TICKETS_FULL_TTL_MS;

  if (needsFull) {
    const q = query(collection(db, "tickets"), where("branch", "==", branch));
    const snap = await getDocs(q);
    const items = sortTicketsDesc(snap.docs.map(mapTicketDoc));
    await cacheSet<CachedCollection<Ticket>>(key, {
      items,
      lastSyncedAt: nowIso,
      fullSyncedAt: nowIso,
    });
    return items;
  }

  // Incremental delta sync since lastSyncedAt (minus 2-minute safety overlap)
  const sinceMs = Math.max(
    0,
    new Date(cached.lastSyncedAt).getTime() - DELTA_OVERLAP_MS,
  );
  const sinceIso = new Date(sinceMs).toISOString();

  const [updatedSnap, statusSnap] = await Promise.all([
    getDocs(
      query(collection(db, "tickets"), where("updatedAt", ">=", sinceIso)),
    ),
    getDocs(
      query(
        collection(db, "tickets"),
        where("lastStatusChange", ">=", sinceIso),
      ),
    ),
  ]);

  const map = new Map<string, Ticket>();
  cached.items.forEach((t) => map.set(t.id, t));

  const mergeSnap = (snap: any) => {
    snap.docs.forEach((d: any) => {
      const ticket = mapTicketDoc(d);
      if (ticket.branch === branch) {
        map.set(ticket.id, ticket);
      }
    });
  };
  mergeSnap(updatedSnap);
  mergeSnap(statusSnap);

  const items = sortTicketsDesc(Array.from(map.values()));
  await cacheSet<CachedCollection<Ticket>>(key, {
    items,
    lastSyncedAt: nowIso,
    fullSyncedAt: cached.fullSyncedAt,
  });
  return items;
};

/**
 * Fetches mechanics using IndexedDB cache (6h TTL) instead of a permanent onSnapshot listener.
 */
export const fetchMechanicsCached = async (
  forceRefresh: boolean = false,
): Promise<MechanicDefinition[]> => {
  if (!db) return [];
  const cached = await cacheGet<CachedCollection<MechanicDefinition>>(
    CACHE_KEYS.mechanics,
  );
  const nowMs = Date.now();
  if (
    !forceRefresh &&
    cached &&
    cached.items.length > 0 &&
    nowMs - new Date(cached.lastSyncedAt).getTime() < MASTER_TTL_MS
  ) {
    return cached.items;
  }

  const snap = await getDocs(collection(db, "mechanics"));
  let items = snap.docs.map(
    (d) => ({ id: d.id, ...d.data() }) as MechanicDefinition,
  );
  if (items.length === 0) {
    await seedFirestoreDefaults();
    const seededSnap = await getDocs(collection(db, "mechanics"));
    items = seededSnap.docs.map(
      (d) => ({ id: d.id, ...d.data() }) as MechanicDefinition,
    );
  }
  const nowIso = new Date().toISOString();
  await cacheSet<CachedCollection<MechanicDefinition>>(CACHE_KEYS.mechanics, {
    items,
    lastSyncedAt: nowIso,
    fullSyncedAt: nowIso,
  });
  return items;
};

/**
 * Fetches services using IndexedDB cache (6h TTL) instead of a permanent onSnapshot listener.
 */
export const fetchServicesCached = async (
  forceRefresh: boolean = false,
): Promise<ServiceDefinition[]> => {
  if (!db) return [];
  const cached = await cacheGet<CachedCollection<ServiceDefinition>>(
    CACHE_KEYS.services,
  );
  const nowMs = Date.now();
  if (
    !forceRefresh &&
    cached &&
    cached.items.length > 0 &&
    nowMs - new Date(cached.lastSyncedAt).getTime() < MASTER_TTL_MS
  ) {
    return cached.items;
  }

  const snap = await getDocs(collection(db, "services"));
  let items = snap.docs.map(
    (d) => ({ id: d.id, ...d.data() }) as ServiceDefinition,
  );
  if (items.length === 0) {
    await seedFirestoreDefaults();
    const seededSnap = await getDocs(collection(db, "services"));
    items = seededSnap.docs.map(
      (d) => ({ id: d.id, ...d.data() }) as ServiceDefinition,
    );
  }
  const nowIso = new Date().toISOString();
  await cacheSet<CachedCollection<ServiceDefinition>>(CACHE_KEYS.services, {
    items,
    lastSyncedAt: nowIso,
    fullSyncedAt: nowIso,
  });
  return items;
};

const mapCustomerDoc = (docSnap: any): Customer => {
  const data = docSnap.data();
  return {
    id: docSnap.id,
    name: data.name || "",
    phone: data.phone || "",
    bikes: Array.isArray(data.bikes) ? data.bikes : [],
  } as Customer;
};

const upsertCustomerInLocalCache = async (customer: Customer) => {
  const cached = await cacheGet<CachedCollection<Customer>>(
    CACHE_KEYS.customers,
  );
  if (!cached) return;
  const map = new Map<string, Customer>();
  cached.items.forEach((c) => map.set(c.id, c));
  const existing = map.get(customer.id);
  if (existing) {
    const mergedBikes = Array.from(
      new Set([...(existing.bikes || []), ...(customer.bikes || [])]),
    );
    map.set(customer.id, {
      ...existing,
      name: customer.name || existing.name,
      phone: customer.phone || existing.phone,
      bikes: mergedBikes,
    });
  } else {
    map.set(customer.id, customer);
  }
  const items = Array.from(map.values()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  await cacheSet<CachedCollection<Customer>>(CACHE_KEYS.customers, {
    ...cached,
    items,
  });
};

const removeCustomerFromLocalCache = async (customerId: string) => {
  const cached = await cacheGet<CachedCollection<Customer>>(
    CACHE_KEYS.customers,
  );
  if (!cached) return;
  await cacheSet<CachedCollection<Customer>>(CACHE_KEYS.customers, {
    ...cached,
    items: cached.items.filter((c) => c.id !== customerId),
  });
};

export const readCachedCustomers = async (): Promise<Customer[] | null> => {
  const cached = await cacheGet<CachedCollection<Customer>>(
    CACHE_KEYS.customers,
  );
  return cached ? cached.items : null;
};

/**
 * Loads customers on demand with IndexedDB cache + incremental delta sync (`updatedAt >= since`).
 * Replaces the expensive global onSnapshot over the entire customers collection.
 */
export const syncCustomersCached = async (
  forceFull: boolean = false,
): Promise<Customer[]> => {
  if (!db) return [];

  const cached = await cacheGet<CachedCollection<Customer>>(
    CACHE_KEYS.customers,
  );
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const needsFull =
    forceFull ||
    !cached ||
    !cached.fullSyncedAt ||
    nowMs - new Date(cached.fullSyncedAt).getTime() > CUSTOMERS_FULL_TTL_MS;

  if (needsFull) {
    const snap = await getDocs(collection(db, "customers"));
    const items = snap.docs
      .map(mapCustomerDoc)
      .sort((a, b) => a.name.localeCompare(b.name));
    await cacheSet<CachedCollection<Customer>>(CACHE_KEYS.customers, {
      items,
      lastSyncedAt: nowIso,
      fullSyncedAt: nowIso,
    });
    return items;
  }

  // Incremental delta sync for newly created/updated customers
  const sinceMs = Math.max(
    0,
    new Date(cached.lastSyncedAt).getTime() - DELTA_OVERLAP_MS,
  );
  const sinceIso = new Date(sinceMs).toISOString();
  const deltaSnap = await getDocs(
    query(collection(db, "customers"), where("updatedAt", ">=", sinceIso)),
  );

  const map = new Map<string, Customer>();
  cached.items.forEach((c) => map.set(c.id, c));
  deltaSnap.docs.forEach((d) => {
    const c = mapCustomerDoc(d);
    map.set(c.id, c);
  });

  const items = Array.from(map.values()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  await cacheSet<CachedCollection<Customer>>(CACHE_KEYS.customers, {
    items,
    lastSyncedAt: nowIso,
    fullSyncedAt: cached.fullSyncedAt,
  });
  return items;
};

export const subscribeToStorage = (
  onUpdate: (slots: StorageSlot[]) => void,
) => {
  if (!db) return () => {};
  const q = query(collection(db, "storageSlots"));
  return onSnapshot(q, (snapshot) => {
    if (snapshot.empty) {
      initializeStorageSlots();
    } else {
      const slots = snapshot.docs.map(
        (doc) => ({ id: doc.id, ...doc.data() }) as StorageSlot,
      );
      slots.sort((a, b) =>
        a.id.localeCompare(b.id, undefined, {
          numeric: true,
          sensitivity: "base",
        }),
      );
      onUpdate(slots);
    }
  });
};

export const subscribeToStorageRequests = (
  onUpdate: (requests: StorageRequest[]) => void,
) => {
  if (!db) return () => {};
  const q = query(
    collection(db, "storageRequests"),
    where("status", "==", "pending"),
  );
  return onSnapshot(q, (snapshot) => {
    const reqs = snapshot.docs.map(
      (doc) => ({ id: doc.id, ...doc.data() }) as StorageRequest,
    );
    reqs.sort(
      (a, b) =>
        new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
    );
    onUpdate(reqs);
  });
};

// --- ACTIONS ---

export const initializeStorageSlots = async () => {
  if (!db) return;
  const q = query(collection(db, "storageSlots"));
  const snap = await getDocs(q);
  if (!snap.empty) return;

  const batch = writeBatch(db);
  for (let i = 1; i <= 30; i++) {
    const id = `A-${String(i).padStart(2, "0")}`;
    const ref = doc(db, "storageSlots", id);
    batch.set(ref, {
      id,
      status: "vacant",
      lastActivity: new Date().toISOString(),
      history: [],
    });
  }
  await batch.commit();
};

export const addTicketToCloud = async (
  branch: Branch,
  customerName: string,
  phone: string,
  unitSepeda: string,
  serviceTypes: string[],
  notes: string,
  customerId?: string,
  dealposOrderId?: string,
  flags?: flag_type[],
  serviceSkuCodes?: string[],
  dealposOrderNumber?: string,
): Promise<Customer | null> => {
  if (!db) return null;
  const randomSuffix = Math.random().toString(36).substring(2, 7).toUpperCase();
  const uniqueDocId = `T-${Date.now()}-${randomSuffix}`;
  const timestamp = new Date().toISOString();
  const cleanName = customerName.trim();
  const cleanPhone = phone.trim();
  const cleanUnit = unitSepeda.trim();

  let createdCustomerPayload: Customer | null = null;

  try {
    await runTransaction(db, async (transaction) => {
      // === 1. PREPARE REFS & DETERMINE ID ===
      const configRef = doc(db, "settings", `config_${branch}`);
      const ticketRef = doc(db, "tickets", uniqueDocId);

      // Determine Customer Ref & ID outside getting
      let finalCustomerId = customerId;
      let custRef;

      if (finalCustomerId) {
        custRef = doc(db, "customers", finalCustomerId);
      } else {
        custRef = doc(collection(db, "customers")); // New Doc
        finalCustomerId = custRef.id;
      }

      // === 2. EXECUTE ALL READS FIRST ===
      const configDoc = await transaction.get(configRef);

      let custDoc = null;
      if (customerId) {
        custDoc = await transaction.get(custRef);
      }

      // === 3. WRITES ===

      // Ticket Counter Logic
      let nextNum = 1;
      if (configDoc.exists()) {
        nextNum = (configDoc.data().ticketCounter || 0) + 1;
        transaction.update(configRef, { ticketCounter: nextNum });
      } else {
        transaction.set(configRef, { ticketCounter: 1 });
      }

      // Customer Logic
      if (custDoc && custDoc.exists()) {
        const existingBikes = custDoc.data().bikes || [];
        // Only update if bike not present
        if (!existingBikes.includes(cleanUnit)) {
          const updatedBikes = [...existingBikes, cleanUnit];
          transaction.update(custRef, {
            bikes: updatedBikes,
            updatedAt: timestamp,
          });
          createdCustomerPayload = {
            id: finalCustomerId!,
            name: custDoc.data().name || cleanName,
            phone: custDoc.data().phone || cleanPhone,
            bikes: updatedBikes,
          };
        }
      } else {
        // New Customer
        transaction.set(custRef, {
          id: finalCustomerId,
          name: cleanName,
          phone: cleanPhone,
          bikes: [cleanUnit],
          updatedAt: timestamp,
        });
        createdCustomerPayload = {
          id: finalCustomerId!,
          name: cleanName,
          phone: cleanPhone,
          bikes: [cleanUnit],
        };
      }

      let finalOrderNumber = dealposOrderNumber || "";
      if (!finalOrderNumber && dealposOrderId) {
        const cleanId = dealposOrderId.replace(/^#+/, "");
        const isGuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanId) || cleanId.length > 20;
        if (!isGuid) {
          finalOrderNumber = cleanId;
        }
      }

      // Create Ticket
      transaction.set(ticketRef, {
        id: uniqueDocId,
        branch,
        customerName: cleanName,
        phone: cleanPhone,
        unitSepeda: cleanUnit,
        serviceTypes,
        mechanic: null,
        status: "waiting",
        notes: notes || null,
        ticketNumber: nextNum.toString(),
        lastStatusChange: timestamp,
        updatedAt: timestamp,
        activeTimer: "00:00:00:00",
        pauseTimer: "00:00:00:00",
        timestamps: {
          arrival: timestamp,
          called: null,
          ready: null,
          taken: null,
          finished: null,
        },
        dealposOrderId: dealposOrderId || null,
        dealposOrderNumber: finalOrderNumber || null,
        serviceSkuCodes: serviceSkuCodes || null,
        flags: flags || null,
        flag_types: flags || null,
      });
    });

    if (createdCustomerPayload) {
      await upsertCustomerInLocalCache(createdCustomerPayload);
    }
    return createdCustomerPayload;
  } catch (e) {
    console.error("Transaction failed: ", e);
    alert("Gagal membuat tiket. Cek koneksi.");
    return null;
  }
};

export const isTicketExcludedFromFollowUp = (ticket: Ticket): boolean => {
  if (!ticket) return false;

  // 1. Check client name (case-insensitive)
  const nameLower = (ticket.customerName || "").toLowerCase();
  if (
    nameLower.includes("bengkel") ||
    nameLower.includes("daniel dewata") ||
    nameLower.includes("ko daniel")
  ) {
    return true;
  }

  // 2. Check SKU codes
  if (ticket.serviceSkuCodes && ticket.serviceSkuCodes.length > 0) {
    const excludedSkus = new Set([
      "DBJSR069",
      "DBJS75",
      "DBJS72",
      "DBJS70",
      "DBJS71",
      "DBJSR067",
      "DBJSR017",
      "DBJS25",
      "DBJSR012",
      "DBJSR075",
      "DBJSR076",
      "DBJSR079",
      "DBJSR078",
      "DBJSR011",
      "DBJSR025",
      "DBJSR032",
      "DBJSR009",
      "DBJSR029",
      "DBJSR008",
      "DBJSR006",
      "DBJSR007",
      "DBJS4",
      "DBJSR073",
      "DBJSR016",
      "DBJSR072",
      "DBJSR068",
      "DBJS21",
      "DBJSR037",
      "DBJSR013",
      "DBJSR035"
    ]);

    // Ticket must ONLY contain excluded SKU codes to be excluded
    const hasOnlyExcludedSkus = ticket.serviceSkuCodes.every((sku) => {
      const cleanSku = (sku || "").trim().toUpperCase();
      return excludedSkus.has(cleanSku);
    });

    if (hasOnlyExcludedSkus) {
      return true;
    }
  }

  return false;
};

export const updateTicketStatusInCloud = async (
  id: string,
  currentTicket: Ticket,
  status: TicketStatus,
  mechanic?: string,
  notes?: string,
  reason?: string,
  followUpResult?: string,
  followUpPhotoUrl?: string
) => {
  if (!db) return;

  let finalStatus = status;
  if (status === "taken") {
    // If ticket is excluded from follow up, elevate directly to "done" (SELESAI)
    if (isTicketExcludedFromFollowUp(currentTicket)) {
      finalStatus = "done";
    }
  }

  const updates: any = { status: finalStatus };
  const now = new Date();
  const nowIso = now.toISOString();
  const nowMs = now.getTime();

  let activeSec = parseDDHHMMSSToSeconds(currentTicket.activeTimer);
  let pauseSec = parseDDHHMMSSToSeconds(currentTicket.pauseTimer);

  if (finalStatus !== currentTicket.status) {
    const prevStatus = currentTicket.status;
    let lastChangeMs = currentTicket.lastStatusChange
      ? new Date(currentTicket.lastStatusChange).getTime()
      : null;

    if (!lastChangeMs || isNaN(lastChangeMs)) {
      if (prevStatus === "active" && currentTicket.timestamps?.called) {
        lastChangeMs = new Date(currentTicket.timestamps.called).getTime();
      } else if ((prevStatus === "pending" || prevStatus === "waiting") && currentTicket.timestamps?.arrival) {
        lastChangeMs = new Date(currentTicket.timestamps.arrival).getTime();
      }
    }

    if (lastChangeMs && !isNaN(lastChangeMs) && nowMs > lastChangeMs) {
      const elapsedSeconds = Math.floor((nowMs - lastChangeMs) / 1000);
      if (elapsedSeconds > 0) {
        if (prevStatus === "active") {
          activeSec += elapsedSeconds;
        } else if (prevStatus === "pending") {
          pauseSec += elapsedSeconds;
        }
      }
    }

    updates.lastStatusChange = nowIso;
  }

  updates.activeTimer = formatTimerDDHHMMSS(activeSec);
  updates.pauseTimer = formatTimerDDHHMMSS(pauseSec);
  let updatedFlags = [...(currentTicket.flags || [])];
  let flagsChanged = false;

  if (finalStatus === "active" && currentTicket.status === "waiting")
    updates["timestamps.called"] = new Date().toISOString();
  if (finalStatus === "ready") {
    updates["timestamps.ready"] = new Date().toISOString();
    const netSec = Math.max(0, activeSec - pauseSec);
    if (netSec < 300) {
      // Less than 5 minutes work duration
      if (!updatedFlags.includes("ANOMALI_DURASI_SERVICE" as any)) {
        updatedFlags.push("ANOMALI_DURASI_SERVICE" as any);
        flagsChanged = true;
      }
    }
  }
  if (finalStatus === "taken")
    updates["timestamps.taken"] = new Date().toISOString();
  if (finalStatus === "done") {
    updates["timestamps.finished"] = new Date().toISOString();
    // If we skipped directly from ready to done because of exclusion,
    // let's record the timestamps.taken as well
    if (!currentTicket.timestamps.taken) {
      updates["timestamps.taken"] = new Date().toISOString();
    }

    // Auto-detect late follow-up (total max 8 days since unit taken)
    if (currentTicket.timestamps.taken) {
      const takenTime = new Date(currentTicket.timestamps.taken).getTime();
      const daysSinceTaken = (Date.now() - takenTime) / (1000 * 3600 * 24);
      if (daysSinceTaken >= 8) {
        if (!updatedFlags.includes("TELAT_FOLLOW_UP" as any)) {
          updatedFlags.push("TELAT_FOLLOW_UP" as any);
          flagsChanged = true;
        }
        if (!updatedFlags.includes("LATE_FOLLOW_UP" as any)) {
          updatedFlags.push("LATE_FOLLOW_UP" as any);
          flagsChanged = true;
        }
      }
    }
  }

  if (flagsChanged) {
    updates.flags = updatedFlags;
  }
  if (mechanic !== undefined) updates.mechanic = mechanic;
  if (reason !== undefined) updates.cancellationReason = reason;
  if (followUpResult !== undefined) updates.followUpResult = followUpResult;
  if (followUpPhotoUrl !== undefined) updates.followUpPhotoUrl = followUpPhotoUrl;

  let finalNotes = notes;
  if (notes !== undefined && status === "pending" && currentTicket.notes) {
    const timestamp = new Date().toLocaleTimeString("id-ID", {
      hour: "2-digit",
      minute: "2-digit",
    });
    finalNotes = `${currentTicket.notes} | [${timestamp}] ${notes}`;
  }
  if (finalNotes !== undefined) updates.notes = finalNotes;

  updates.updatedAt = nowIso;
  await updateDoc(doc(db, "tickets", id), updates);
  emitLocalTicketMutation(id, updates);
};

export const updateTicketServicesInCloud = async (
  id: string,
  serviceTypes: string[],
  notes?: string,
) => {
  if (!db) return;
  const updates: any = { serviceTypes, updatedAt: new Date().toISOString() };
  if (notes !== undefined) updates.notes = notes;
  await updateDoc(doc(db, "tickets", id), updates);
  emitLocalTicketMutation(id, updates);
};

export const connectTicketToDealposOrderIdInCloud = async (
  id: string,
  dealposOrderId: string,
  customerName?: string,
  phone?: string,
  serviceSkuCodes?: string[],
  flags?: flag_type[],
  dealposOrderNumber?: string,
) => {
  if (!db) return;
  const docRef = doc(db, "tickets", id);
  const updates: any = { dealposOrderId, updatedAt: new Date().toISOString() };
  if (customerName) updates.customerName = customerName;
  if (phone) updates.phone = phone;
  if (serviceSkuCodes) updates.serviceSkuCodes = serviceSkuCodes;
  
  let finalOrderNumber = dealposOrderNumber || "";
  if (!finalOrderNumber && dealposOrderId) {
    const cleanId = dealposOrderId.replace(/^#+/, "");
    const isGuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanId) || cleanId.length > 20;
    if (!isGuid) {
      finalOrderNumber = cleanId;
    }
  }
  if (finalOrderNumber) {
    updates.dealposOrderNumber = finalOrderNumber;
  }

  if (flags && flags.length > 0) {
    try {
      const docSnap = await getDoc(docRef);
      if (docSnap.exists()) {
        const data = docSnap.data();
        const existingFlags = data.flags || data.flag_types || [];
        const mergedFlags = Array.from(new Set([...existingFlags, ...flags]));
        updates.flags = mergedFlags;
        updates.flag_types = mergedFlags;
      } else {
        updates.flags = flags;
        updates.flag_types = flags;
      }
    } catch (err) {
      console.error("Error merging flags during reconnect:", err);
      updates.flags = flags;
      updates.flag_types = flags;
    }
  }

  await updateDoc(docRef, updates);
  emitLocalTicketMutation(id, updates);
};

export const debugFastForwardTaken = async (id: string) => {
  if (!db) return;
  const threeDaysAgo = new Date();
  threeDaysAgo.setDate(threeDaysAgo.getDate() - 3);
  const nowIso = new Date().toISOString();
  const patch = {
    status: "taken",
    "timestamps.taken": threeDaysAgo.toISOString(),
    updatedAt: nowIso,
  };
  await updateDoc(doc(db, "tickets", id), patch);
  emitLocalTicketMutation(id, patch);
};

export const updateCustomerInCloud = async (
  id: string,
  name: string,
  phone: string,
  bikes: string[],
) => {
  if (!db) return;
  await updateDoc(doc(db, "customers", id), {
    name,
    phone,
    bikes,
    updatedAt: new Date().toISOString(),
  });
  await upsertCustomerInLocalCache({ id, name, phone, bikes });
};

export const removeCustomerFromCloud = async (id: string) => {
  if (!db) return;
  await deleteDoc(doc(db, "customers", id));
  await removeCustomerFromLocalCache(id);
};

export const deleteStorageRequest = async (id: string) => {
  if (!db) return;
  await deleteDoc(doc(db, "storageRequests", id));
};

const safeDate = (dateStr: string) => {
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return new Date().toISOString();
    return d.toISOString();
  } catch {
    return new Date().toISOString();
  }
};

export const adjustStorageContract = async (
  slotId: string,
  newStartDate: string,
  newEndDate: string,
) => {
  if (!db) return;
  const safeStart = safeDate(newStartDate);
  const safeEnd = safeDate(newEndDate);

  const log: StorageLog = {
    id: Date.now().toString(),
    action: "extend",
    timestamp: new Date().toISOString(),
    notes: `Contract adjusted. Start: ${safeStart}, End: ${safeEnd}`,
  };

  const slotRef = doc(db, "storageSlots", slotId);
  const slotSnap = await getDoc(slotRef);
  if (slotSnap.exists()) {
    const currentHistory = slotSnap.data().history || [];
    await updateDoc(slotRef, {
      inDate: safeStart,
      expiryDate: safeEnd,
      history: [...currentHistory, log],
    });
  }
};

export const moveStorageSlot = async (fromSlotId: string, toSlotId: string) => {
  if (!db) return;
  const timestamp = new Date().toISOString();

  await runTransaction(db, async (transaction) => {
    const fromRef = doc(db, "storageSlots", fromSlotId);
    const toRef = doc(db, "storageSlots", toSlotId);

    // 1. READS
    const fromSnap = await transaction.get(fromRef);
    const toSnap = await transaction.get(toRef);

    if (!fromSnap.exists() || !toSnap.exists()) throw "Slot not found";

    const fromData = fromSnap.data() as StorageSlot;
    const toData = toSnap.data() as StorageSlot;

    if (fromData.status === "vacant") throw "Source slot is empty";
    if (toData.status !== "vacant") throw "Target slot is occupied";

    // 2. WRITES
    const customerSnapshot = {
      name: fromData.customerName || "Unknown",
      bike: fromData.bikeModel || "Unknown",
    };

    const leaveLog: any = {
      id: Date.now().toString() + "_1",
      action: "checkout",
      timestamp,
      notes: `Moved to slot ${toSlotId}`,
      storageTicketId: fromData.storageTicketId || null,
      customerSnapshot: customerSnapshot,
    };

    const arriveLog: any = {
      id: Date.now().toString() + "_2",
      action: "check_in",
      timestamp,
      notes: `Moved from slot ${fromSlotId}`,
      storageTicketId: fromData.storageTicketId || null,
      customerSnapshot: customerSnapshot,
    };

    // Transfer Data
    const toUpdate = sanitizePayload({
      status: fromData.status,
      lastActivity: fromData.lastActivity || timestamp,
      customerId: fromData.customerId,
      customerName: fromData.customerName,
      customerPhone: fromData.customerPhone,
      bikeModel: fromData.bikeModel,
      inDate: fromData.inDate,
      expiryDate: fromData.expiryDate,
      notes: fromData.notes,
      photos: fromData.photos,
      storageTicketId: fromData.storageTicketId,
      history: [...(toData.history || []), arriveLog],
    });

    transaction.update(toRef, toUpdate);

    // Clear Source
    transaction.update(fromRef, {
      status: "vacant",
      customerId: deleteField(),
      customerName: deleteField(),
      customerPhone: deleteField(),
      bikeModel: deleteField(),
      inDate: deleteField(),
      expiryDate: deleteField(),
      notes: deleteField(),
      photos: deleteField(),
      storageTicketId: deleteField(),
      history: [...(fromData.history || []), leaveLog],
    });
  });
};

export const updateStorageSlot = async (
  slotId: string,
  updates: Partial<StorageSlot>,
  logAction?: "ride_out" | "ride_return" | "checkout",
  logPhoto?: File,
) => {
  if (!db) return;
  const timestamp = new Date().toISOString();
  const slotRef = doc(db, "storageSlots", slotId);

  // Single read instead of up to 3 separate getDoc calls
  const slotSnap = await getDoc(slotRef);
  if (!slotSnap.exists()) return;
  const data = slotSnap.data() as StorageSlot;

  let uploadedPhotoUrl: string | undefined = undefined;
  if (logPhoto) {
    const custName = data.customerName || "Unknown";
    const bikeModel = data.bikeModel || "Unknown";
    const urls = await uploadFilesToStorage(slotId, [logPhoto], custName, bikeModel);
    if (urls.length > 0) uploadedPhotoUrl = urls[0];
  }

  if (logAction === "checkout") {
    const sessionPhotos: string[] = [];
    if (data.photos) sessionPhotos.push(...data.photos);

    const existingHistory = data.history || [];
    existingHistory.forEach((h: any) => {
      if (h.storageTicketId === data.storageTicketId && h.photos) {
        sessionPhotos.push(...h.photos);
      }
    });
    if (uploadedPhotoUrl) {
      sessionPhotos.push(uploadedPhotoUrl);
    }

    if (sessionPhotos.length > 0) {
      await archiveStoragePhotos(slotId, data.storageTicketId, sessionPhotos);
    }
  }

  if (logAction === "ride_out" || logAction === "ride_return") {
    updates.lastActivity = timestamp;
  }

  let history = data.history || [];

  const customerSnapshot =
    data.status === "occupied" || data.status === "on_ride"
      ? {
          name: data.customerName || "Unknown",
          bike: data.bikeModel || "Unknown",
        }
      : null;

  if (logAction) {
    const log = sanitizePayload({
      id: Date.now().toString(),
      action: logAction,
      timestamp,
      notes: updates.notes,
      photos: uploadedPhotoUrl ? [uploadedPhotoUrl] : [],
      storageTicketId: data.storageTicketId,
      customerSnapshot: customerSnapshot,
    });
    history = [...history, log];
  }

  const firestoreUpdates: any = { history };
  Object.entries(updates).forEach(([key, value]) => {
    if (value === undefined) {
      firestoreUpdates[key] = deleteField();
    } else {
      firestoreUpdates[key] = value;
    }
  });

  await updateDoc(slotRef, firestoreUpdates);
};

export const approveStorageRequest = async (
  reqId: string,
  slotId: string,
  data: {
    name: string;
    phone: string;
    bikeModel: string;
    startDate: string;
    endDate: string;
    notes: string;
    photos: File[];
  },
) => {
  if (!db) return;

  // 0. UPLOAD PHOTOS TO STORAGE FIRST
  let uploadedPhotoUrls: string[] = [];
  if (data.photos && data.photos.length > 0) {
    uploadedPhotoUrls = await uploadFilesToStorage(slotId, data.photos, data.name, data.bikeModel);
  }

  // Determine Customer ID logic OUTSIDE transaction to allow searching
  let customerId: string | null = null;
  try {
    const q = query(
      collection(db, "customers"),
      where("phone", "==", data.phone),
    );
    const querySnapshot = await getDocs(q);

    if (!querySnapshot.empty) {
      customerId = querySnapshot.docs[0].id;
    } else {
      customerId = "CUST-" + Date.now();
    }
  } catch (e) {
    console.error("Error looking up customer:", e);
    customerId = "CUST-" + Date.now();
  }

  const timestamp = new Date().toISOString();
  const storageTicketId = `ST-${Date.now().toString().slice(-6)}`;
  const inDate = safeDate(data.startDate);
  const expiryDate = safeDate(data.endDate);

  const customerSnapshot = { name: data.name, bike: data.bikeModel };

  const log = sanitizePayload({
    id: Date.now().toString(),
    action: "check_in",
    timestamp,
    notes: `Approved from request #${reqId.slice(-4)}. ${data.notes || ""}`,
    storageTicketId: storageTicketId,
    customerSnapshot,
    photos: uploadedPhotoUrls.length > 0 ? uploadedPhotoUrls : [],
  });

  await runTransaction(db, async (transaction) => {
    // === 1. PREPARE REFS ===
    const slotRef = doc(db, "storageSlots", slotId);
    const custRef = doc(db, "customers", customerId!);
    const reqRef = doc(db, "storageRequests", reqId);

    // === 2. EXECUTE ALL READS FIRST ===
    const slotDoc = await transaction.get(slotRef);
    const custDoc = await transaction.get(custRef);
    // We read request just to be safe with ordering, although we know it exists.
    const reqDoc = await transaction.get(reqRef);

    // === 3. WRITES ===

    // Upsert Customer
    if (custDoc.exists()) {
      const existingBikes = custDoc.data().bikes || [];
      if (!existingBikes.includes(data.bikeModel)) {
        transaction.update(custRef, {
          bikes: [...existingBikes, data.bikeModel],
          name: data.name,
          updatedAt: timestamp,
        });
      }
    } else {
      transaction.set(custRef, {
        id: customerId,
        name: data.name,
        phone: data.phone,
        bikes: [data.bikeModel],
        updatedAt: timestamp,
      });
    }

    // Update Slot
    const currentHistory = slotDoc.exists() ? slotDoc.data().history || [] : [];
    const updatePayload = sanitizePayload({
      status: "occupied",
      customerId: customerId,
      customerName: data.name,
      customerPhone: data.phone,
      bikeModel: data.bikeModel,
      inDate: inDate,
      expiryDate: expiryDate,
      notes: data.notes,
      lastActivity: timestamp,
      history: [...currentHistory, log],
      photos: uploadedPhotoUrls,
      storageTicketId: storageTicketId,
    });

    transaction.update(slotRef, updatePayload);

    // Update Request
    if (reqDoc.exists()) {
      transaction.update(reqRef, { status: "approved" });
    }
  });
};

export const checkInStorage = async (
  slotId: string,
  customer: Customer | { name: string; phone: string; bikes: string[] },
  bikeModel: string,
  startDate: string,
  endDate: string,
  notes: string,
  photos: File[],
) => {
  if (!db) return;

  let uploadedPhotoUrls: string[] = [];
  if (photos && photos.length > 0) {
    uploadedPhotoUrls = await uploadFilesToStorage(slotId, photos, customer.name, bikeModel);
  }
  const inDate = safeDate(startDate);
  const expiryDate = safeDate(endDate);
  const timestamp = new Date().toISOString();
  const storageTicketId = `ST-${Date.now().toString().slice(-6)}`;

  const customerSnapshot = { name: customer.name, bike: bikeModel };

  const log = sanitizePayload({
    id: Date.now().toString(),
    action: "check_in",
    timestamp,
    notes: notes,
    storageTicketId: storageTicketId,
    customerSnapshot,
    photos: uploadedPhotoUrls.length > 0 ? uploadedPhotoUrls : [],
  });

  await runTransaction(db, async (transaction) => {
    // === 1. PREPARE REFS ===
    const slotRef = doc(db, "storageSlots", slotId);

    let customerId: string;
    let custRef;

    if ("id" in customer && customer.id) {
      customerId = customer.id;
      custRef = doc(db, "customers", customerId);
    } else {
      custRef = doc(collection(db, "customers"));
      customerId = custRef.id;
    }

    // === 2. EXECUTE ALL READS FIRST ===
    const slotDoc = await transaction.get(slotRef);

    // Read customer doc if ID known
    let custDoc = null;
    if ("id" in customer && customer.id) {
      custDoc = await transaction.get(custRef);
    }

    // === 3. WRITES ===

    // Customer Upsert
    if (custDoc && custDoc.exists()) {
      const bikes = custDoc.data().bikes || [];
      if (!bikes.includes(bikeModel)) {
        transaction.update(custRef, {
          bikes: [...bikes, bikeModel],
          updatedAt: timestamp,
        });
      }
    } else {
      transaction.set(custRef, {
        id: customerId,
        name: customer.name,
        phone: customer.phone,
        bikes: [bikeModel],
        updatedAt: timestamp,
      });
    }

    // Slot Update
    const currentHistory = slotDoc.exists() ? slotDoc.data().history || [] : [];
    const updatePayload = sanitizePayload({
      status: "occupied",
      customerId,
      customerName: customer.name,
      customerPhone: customer.phone,
      bikeModel,
      inDate,
      expiryDate,
      notes: notes,
      lastActivity: inDate,
      history: [...currentHistory, log],
      photos: uploadedPhotoUrls,
      storageTicketId: storageTicketId,
    });

    transaction.update(slotRef, updatePayload);
  });
};

// --- NEW EXPORTS ---

export const formatTime = (dateString: string | null | undefined) => {
  if (!dateString) return "-";
  const date = new Date(dateString);
  if (isNaN(date.getTime())) return "-";
  const d = String(date.getDate()).padStart(2, "0");
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const y = date.getFullYear();
  const time = date
    .toLocaleTimeString("id-ID", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
    .replace(".", ":");
  return `${d}/${m}/${y} ${time}`;
};

export const addMechanicToCloud = async (name: string, branches: Branch[]) => {
  if (!db) return null;
  const id = name.toLowerCase().replace(/\s+/g, "_");
  const mech: MechanicDefinition = { id, name, branches };
  await setDoc(doc(db, "mechanics", id), mech);
  await cacheDelete(CACHE_KEYS.mechanics);
  return mech;
};

export const updateMechanicInCloud = async (
  id: string,
  name: string,
  branches: Branch[],
) => {
  if (!db) return;
  await updateDoc(doc(db, "mechanics", id), { name, branches });
  await cacheDelete(CACHE_KEYS.mechanics);
};

export const removeMechanicFromCloud = async (id: string) => {
  if (!db) return;
  await deleteDoc(doc(db, "mechanics", id));
  await cacheDelete(CACHE_KEYS.mechanics);
};

export const addServiceToCloud = async (name: string, branches: Branch[]) => {
  if (!db) return null;
  const id = "SVC-" + Date.now();
  const svc: ServiceDefinition = { id, name, branches };
  await setDoc(doc(db, "services", id), svc);
  await cacheDelete(CACHE_KEYS.services);
  return svc;
};

export const updateServiceInCloud = async (
  id: string,
  name: string,
  branches: Branch[],
) => {
  if (!db) return;
  await updateDoc(doc(db, "services", id), { name, branches });
  await cacheDelete(CACHE_KEYS.services);
};

export const removeServiceFromCloud = async (id: string) => {
  if (!db) return;
  await deleteDoc(doc(db, "services", id));
  await cacheDelete(CACHE_KEYS.services);
};

export const wipeDatabase = async () => {
  if (!db) return;
  // Note: Calling logic handles confirmation prompt, this function just executes.
  await wipeServiceData();
  await wipeStorageData();
};

export const wipeServiceData = async (branch?: string | null) => {
  if (!db) return;
  const collections = ["tickets", "customers"];
  for (const colName of collections) {
    let q;
    if (colName === "tickets" && branch) {
      q = query(collection(db, colName), where("branch", "==", branch));
    } else if (colName === "customers" && branch) {
      continue; // Don't wipe cross-branch customers when resetting a specific branch
    } else {
      q = query(collection(db, colName));
    }
    const snap = await getDocs(q);
    const batch = writeBatch(db);
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  if (branch === "mk" || branch === "pik") {
    await cacheDelete(CACHE_KEYS.ticketsBranch(branch));
  } else {
    await cacheDelete(CACHE_KEYS.ticketsBranch("mk"));
    await cacheDelete(CACHE_KEYS.ticketsBranch("pik"));
    await cacheDelete(CACHE_KEYS.customers);
  }
};

export const wipeStorageData = async (branch?: string | null) => {
  if (!db) return;
  // Storage is currently scoped globally or PIK only.
  // If branch is MK, we skip wiping storage to avoid cross-branch wipes
  if (branch === "mk") return; 

  const collections = ["storageSlots", "storageRequests"];
  for (const colName of collections) {
    const q = query(collection(db, colName));
    const snap = await getDocs(q);
    const batch = writeBatch(db);
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  await initializeStorageSlots();
};

export const resetTicketNumber = async (branch?: string | null) => {
  if (!db) return;
  const docId = branch ? `config_${branch}` : "config";
  await setDoc(doc(db, "settings", docId), { ticketCounter: 0 });
};

export const createStorageRequest = async (
  name: string,
  phone: string,
  bikeModel: string,
  durationMonths: number,
  notes?: string,
) => {
  if (!db) return;
  const req: StorageRequest = {
    id: "REQ-" + Date.now(),
    name,
    phone,
    bikeModel,
    durationMonths,
    notes,
    timestamp: new Date().toISOString(),
    status: "pending",
  };
  await setDoc(doc(db, "storageRequests", req.id), req);
};

export const readCachedIgnoredDealpos = async (): Promise<string[] | null> => {
  const cached = await cacheGet<CachedCollection<string>>(
    CACHE_KEYS.ignoredDealpos,
  );
  return cached ? cached.items : null;
};

/**
 * Loads ignored DealPOS order IDs using IndexedDB cache + incremental delta sync via `timestamp`.
 */
export const syncIgnoredDealposCached = async (
  forceFull: boolean = false,
): Promise<string[]> => {
  if (!db) return [];

  const cached = await cacheGet<CachedCollection<string>>(
    CACHE_KEYS.ignoredDealpos,
  );
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const needsFull =
    forceFull ||
    !cached ||
    !cached.fullSyncedAt ||
    nowMs - new Date(cached.fullSyncedAt).getTime() > TICKETS_FULL_TTL_MS;

  if (needsFull) {
    const snap = await getDocs(collection(db, "ignoredDealpos"));
    const items = snap.docs.map((d) => d.id);
    await cacheSet<CachedCollection<string>>(CACHE_KEYS.ignoredDealpos, {
      items,
      lastSyncedAt: nowIso,
      fullSyncedAt: nowIso,
    });
    return items;
  }

  const sinceMs = Math.max(
    0,
    new Date(cached.lastSyncedAt).getTime() - DELTA_OVERLAP_MS,
  );
  const sinceIso = new Date(sinceMs).toISOString();
  const deltaSnap = await getDocs(
    query(collection(db, "ignoredDealpos"), where("timestamp", ">=", sinceIso)),
  );
  const idSet = new Set<string>(cached.items);
  deltaSnap.docs.forEach((d) => idSet.add(d.id));
  const items = Array.from(idSet);

  await cacheSet<CachedCollection<string>>(CACHE_KEYS.ignoredDealpos, {
    items,
    lastSyncedAt: nowIso,
    fullSyncedAt: cached.fullSyncedAt,
  });
  return items;
};

export const ignoreDealposOrderIdInCloud = async (orderId: string) => {
  if (!db) return;
  const nowIso = new Date().toISOString();
  await setDoc(doc(db, "ignoredDealpos", orderId), {
    ignored: true,
    timestamp: nowIso,
  });
  const cached = await cacheGet<CachedCollection<string>>(
    CACHE_KEYS.ignoredDealpos,
  );
  if (cached && !cached.items.includes(orderId)) {
    await cacheSet<CachedCollection<string>>(CACHE_KEYS.ignoredDealpos, {
      ...cached,
      items: [...cached.items, orderId],
      lastSyncedAt: nowIso,
    });
  }
};

export const toggleBengkelOpenInCloud = async (branch: Branch, isOpen: boolean) => {
  if (!db) return;
  const configRef = doc(db, "settings", `config_${branch}`);
  await updateDoc(configRef, { isBengkelOpen: isOpen }).catch(async () => {
    await setDoc(configRef, { isBengkelOpen: isOpen, ticketCounter: 0, isOvertimeActive: false });
  });
};

export const toggleOvertimeInCloud = async (branch: Branch, isOvertime: boolean) => {
  if (!db) return;
  const configRef = doc(db, "settings", `config_${branch}`);
  await updateDoc(configRef, { isOvertimeActive: isOvertime }).catch(async () => {
    await setDoc(configRef, { isOvertimeActive: isOvertime, ticketCounter: 0, isBengkelOpen: true });
  });
};

export const updateOperationalConfigInCloud = async (
  branch: Branch,
  updates: {
    isBengkelOpen?: boolean;
    isOvertimeActive?: boolean;
    isDebriefInProgress?: boolean;
    debriefFrozenAt?: string | null;
    overtimeTicketIds?: string[];
    overtimeStoppedAt?: string | null;
  }
) => {
  if (!db) return;
  const configRef = doc(db, "settings", `config_${branch}`);
  await updateDoc(configRef, updates as any).catch(async () => {
    await setDoc(configRef, {
      ticketCounter: 0,
      isBengkelOpen: true,
      isOvertimeActive: false,
      isDebriefInProgress: false,
      debriefFrozenAt: null,
      overtimeTicketIds: [],
      ...updates,
    });
  });
};

export const updateTicketInCloud = async (id: string, updates: any) => {
  if (!db) return;
  const ticketRef = doc(db, "tickets", id);
  const payload = { ...updates, updatedAt: new Date().toISOString() };
  await updateDoc(ticketRef, payload);
  emitLocalTicketMutation(id, payload);
};

export const reconcileTicketInCloud = async (
  ticketId: string,
  isWrittenOff: boolean,
  reason?: string,
  reviewerName?: string
) => {
  if (!db) return;
  const nowIso = new Date().toISOString();
  const ticketRef = doc(db, "tickets", ticketId);
  await updateDoc(ticketRef, {
    isWrittenOff,
    writeOffReason: isWrittenOff ? (reason || "") : deleteField(),
    writtenOffAt: isWrittenOff ? nowIso : deleteField(),
    writtenOffBy: isWrittenOff ? (reviewerName || "Supervisor") : deleteField(),
    updatedAt: nowIso,
  });
  emitLocalTicketMutation(ticketId, {
    isWrittenOff,
    writeOffReason: isWrittenOff ? (reason || "") : "__DELETE_FIELD__",
    writtenOffAt: isWrittenOff ? nowIso : "__DELETE_FIELD__",
    writtenOffBy: isWrittenOff ? (reviewerName || "Supervisor") : "__DELETE_FIELD__",
    updatedAt: nowIso,
  });
};

export const subscribeToOperationalStatus = (
  branch: Branch,
  onUpdate: (data: {
    isBengkelOpen: boolean;
    isOvertimeActive: boolean;
    isDebriefInProgress?: boolean;
    debriefFrozenAt?: string | null;
    overtimeTicketIds?: string[];
    overtimeStoppedAt?: string | null;
  }) => void
) => {
  if (!db) return () => {};
  const configRef = doc(db, "settings", `config_${branch}`);
  return onSnapshot(
    configRef,
    (docSnap) => {
      if (docSnap.exists()) {
        const data = docSnap.data();
        onUpdate({
          isBengkelOpen: data.isBengkelOpen !== undefined ? data.isBengkelOpen : true,
          isOvertimeActive: data.isOvertimeActive !== undefined ? data.isOvertimeActive : false,
          isDebriefInProgress: data.isDebriefInProgress !== undefined ? data.isDebriefInProgress : false,
          debriefFrozenAt: data.debriefFrozenAt !== undefined ? data.debriefFrozenAt : null,
          overtimeTicketIds: data.overtimeTicketIds !== undefined ? data.overtimeTicketIds : [],
          overtimeStoppedAt: data.overtimeStoppedAt !== undefined ? data.overtimeStoppedAt : null,
        });
      } else {
        onUpdate({
          isBengkelOpen: true,
          isOvertimeActive: false,
          isDebriefInProgress: false,
          debriefFrozenAt: null,
          overtimeTicketIds: [],
          overtimeStoppedAt: null,
        });
      }
    },
    (error) => console.error("Operational status subscription error:", error)
  );
};

export const parseDDHHMMSSToSeconds = (timerStr?: string | null): number => {
  if (!timerStr || typeof timerStr !== "string") return 0;
  const parts = timerStr.split(":").map((p) => parseInt(p, 10));
  if (parts.some((p) => isNaN(p))) return 0;

  if (parts.length === 4) {
    const [d, h, m, s] = parts;
    return d * 86400 + h * 3600 + m * 60 + s;
  } else if (parts.length === 3) {
    const [h, m, s] = parts;
    return h * 3600 + m * 60 + s;
  } else if (parts.length === 2) {
    const [m, s] = parts;
    return m * 60 + s;
  }
  return 0;
};

export const formatTimerDDHHMMSS = (totalSeconds: number): string => {
  if (!totalSeconds || isNaN(totalSeconds) || totalSeconds < 0) return "00:00:00:00";
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = Math.floor(totalSeconds % 60);

  const pad = (num: number) => String(num).padStart(2, "0");
  return `${pad(days)}:${pad(hours)}:${pad(mins)}:${pad(secs)}`;
};

export const formatTimerSeconds = (totalSeconds: number): string => {
  return formatTimerDDHHMMSS(totalSeconds);
};

export const calculateTicketTimers = (
  ticket: Ticket,
  nowMs: number = Date.now(),
  isBengkelOpen: boolean = true,
  isOvertimeActive: boolean = false,
  overtimeTicketIds: string[] = [],
  debriefFrozenAt?: string | null,
  overtimeStoppedAt?: string | null
): { activeSeconds: number; pauseSeconds: number; activeTimer: string; pauseTimer: string } => {
  let activeSeconds = parseDDHHMMSSToSeconds(ticket.activeTimer);
  let pauseSeconds = parseDDHHMMSSToSeconds(ticket.pauseTimer);

  // Check if live timer is currently allowed to run for this card based on store & overtime state
  let isLiveRunning = false;
  if (ticket.status === "active" || ticket.status === "pending") {
    if (isBengkelOpen) {
      isLiveRunning = true;
    } else if (isOvertimeActive) {
      const isOvertimeTicket =
        overtimeTicketIds.includes(ticket.id) || !!ticket.overtimeMechanic;
      if (isOvertimeTicket) {
        isLiveRunning = true;
      }
    }
  }

  if (isLiveRunning) {
    let lastChangeStr: string | null | undefined = ticket.lastStatusChange;
    if (!lastChangeStr) {
      if (ticket.status === "active") {
        lastChangeStr = ticket.timestamps?.called;
      } else if (ticket.status === "pending" || ticket.status === "waiting") {
        lastChangeStr = ticket.timestamps?.arrival;
      }
    }

    if (lastChangeStr) {
      const startTime = new Date(lastChangeStr).getTime();
      let endMs = nowMs;

      if (debriefFrozenAt) {
        endMs = Math.min(endMs, new Date(debriefFrozenAt).getTime());
      }
      if (overtimeStoppedAt && (overtimeTicketIds.includes(ticket.id) || ticket.overtimeMechanic)) {
        endMs = Math.min(endMs, new Date(overtimeStoppedAt).getTime());
      }

      if (!isNaN(startTime) && endMs > startTime) {
        const elapsed = Math.floor((endMs - startTime) / 1000);
        if (ticket.status === "active") {
          activeSeconds += elapsed;
        } else if (ticket.status === "pending") {
          pauseSeconds += elapsed;
        }
      }
    }
  }

  return {
    activeSeconds,
    pauseSeconds,
    activeTimer: formatTimerDDHHMMSS(activeSeconds),
    pauseTimer: formatTimerDDHHMMSS(pauseSeconds),
  };
};

export const calculateTicketWorkDurationSeconds = (
  ticket: Ticket,
  nowMs: number = Date.now(),
  isBengkelOpen: boolean = true,
  isOvertimeActive: boolean = false,
  overtimeTicketIds: string[] = [],
  debriefFrozenAt?: string | null,
  overtimeStoppedAt?: string | null
): number => {
  const { activeSeconds, pauseSeconds } = calculateTicketTimers(
    ticket,
    nowMs,
    isBengkelOpen,
    isOvertimeActive,
    overtimeTicketIds,
    debriefFrozenAt,
    overtimeStoppedAt
  );
  return Math.max(0, activeSeconds - pauseSeconds);
};


