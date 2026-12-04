import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import {
  HashRouter as Router,
  Routes,
  Route,
  Navigate,
  useLocation,
} from "react-router-dom";
import Layout from "./components/Layout";
import { MechanicPauseWarningModal } from "./components/Modals";
import Dashboard from "./pages/Dashboard";
import MechanicMode from "./pages/MechanicMode";
import CustomerDisplay from "./pages/CustomerDisplay";
import Reports from "./pages/Reports";
import Performance from "./pages/Performance";
import Settings from "./pages/Settings";
import StorageMode from "./pages/StorageMode";
import StorageFormPage from "./pages/StorageFormPage";
import {
  Ticket,
  TicketStatus,
  MechanicDefinition,
  ServiceDefinition,
  Branch,
  Customer,
  StorageSlot,
  flag_type,
} from "./types";
import {
  subscribeToLiveTickets,
  readCachedBranchTickets,
  syncBranchTickets,
  subscribeLocalTicketMutations,
  fetchMechanicsCached,
  fetchServicesCached,
  readCachedCustomers,
  syncCustomersCached,
  readCachedIgnoredDealpos,
  syncIgnoredDealposCached,
  subscribeToStorage,
  initializeStorageSlots,
  addTicketToCloud,
  updateTicketStatusInCloud,
  updateTicketServicesInCloud,
  connectTicketToDealposOrderIdInCloud,
  addMechanicToCloud,
  updateMechanicInCloud,
  removeMechanicFromCloud,
  addServiceToCloud,
  updateServiceInCloud,
  removeServiceFromCloud,
  updateCustomerInCloud,
  removeCustomerFromCloud,
  ignoreDealposOrderIdInCloud,
  subscribeToOperationalStatus,
  toggleOvertimeInCloud,
  updateOperationalConfigInCloud,
  updateTicketInCloud,
} from "./services/ticketService";
import { MapPin } from "lucide-react";

// Branch Selection Component (mounts with ZERO Firestore subscriptions)
const BranchSelection = ({ onSelect }: { onSelect: (b: Branch) => void }) => (
  <div className="min-h-screen bg-slate-900 flex flex-col items-center justify-center p-4">
    <div className="max-w-4xl w-full grid grid-cols-1 md:grid-cols-2 gap-8">
      <div className="col-span-full text-center mb-4">
        <h1 className="text-4xl font-black text-white italic tracking-tighter uppercase mb-2">
          Daily Bike Jakarta
        </h1>
        <p className="text-slate-400 text-lg">
          Pilih Lokasi Cabang / Branch Location
        </p>
      </div>
      <button
        onClick={() => onSelect("mk")}
        className="group relative bg-blue-600 hover:bg-blue-500 rounded-3xl p-10 flex flex-col items-center justify-center gap-6 transition-all hover:scale-[1.02] shadow-2xl border-4 border-blue-400/30"
      >
        <div className="bg-white/20 p-6 rounded-full text-white group-hover:scale-110 transition-transform">
          <MapPin size={48} />
        </div>
        <div className="text-center">
          <h2 className="text-3xl font-black text-white uppercase tracking-wider">
            Muara Karang
          </h2>
          <p className="text-blue-200 font-bold mt-2">Pusat / Main Branch</p>
        </div>
      </button>
      <button
        onClick={() => onSelect("pik")}
        className="group relative bg-emerald-600 hover:bg-emerald-500 rounded-3xl p-10 flex flex-col items-center justify-center gap-6 transition-all hover:scale-[1.02] shadow-2xl border-4 border-emerald-400/30"
      >
        <div className="bg-white/20 p-6 rounded-full text-white group-hover:scale-110 transition-transform">
          <MapPin size={48} />
        </div>
        <div className="text-center">
          <h2 className="text-3xl font-black text-white uppercase tracking-wider">
            PIK 2
          </h2>
          <p className="text-emerald-200 font-bold mt-2">
            Cabang Baru / New Branch
          </p>
        </div>
      </button>
    </div>
  </div>
);

interface BranchWorkspaceProps {
  currentBranch: Branch;
  onSwitchBranch: () => void;
}

const BranchWorkspace: React.FC<BranchWorkspaceProps> = ({
  currentBranch,
  onSwitchBranch,
}) => {
  const location = useLocation();
  const pathname = location.pathname;

  const isDashboardRoute = pathname === "/" || pathname === "";
  const isMechanicRoute = pathname === "/mechanic";
  const isDisplayRoute = pathname === "/display";
  const isStorageRoute = pathname === "/storage";
  const isReportsRoute = pathname === "/reports";
  const isPerformanceRoute = pathname === "/performance";
  const isSettingsRoute = pathname === "/settings";

  // Minimal live mode for TV Display & Mechanic Mode (only waiting/active/pending/ready)
  const isMinimalLiveRoute = isDisplayRoute || isMechanicRoute;

  const [liveTickets, setLiveTickets] = useState<Ticket[]>([]);
  const [historyTickets, setHistoryTickets] = useState<Ticket[]>([]);
  const [isSyncingHistory, setIsSyncingHistory] = useState(false);
  const hasSyncedHistoryRef = useRef(false);

  const [mechanics, setMechanics] = useState<MechanicDefinition[]>([]);
  const [services, setServices] = useState<ServiceDefinition[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const hasSyncedCustomersRef = useRef(false);

  const [storageSlots, setStorageSlots] = useState<StorageSlot[]>([]);
  const [ignoredDealposIds, setIgnoredDealposIds] = useState<string[]>([]);
  const hasSyncedIgnoredRef = useRef(false);

  const [dealposOrders, setDealposOrders] = useState<any[]>([]);
  const backfilledTicketIdsRef = useRef<Set<string>>(new Set());

  const [isBengkelOpen, setIsBengkelOpen] = useState(true);
  const [isOvertimeActive, setIsOvertimeActive] = useState(false);
  const [isDebriefInProgress, setIsDebriefInProgress] = useState(false);
  const [debriefFrozenAt, setDebriefFrozenAt] = useState<string | null>(null);
  const [overtimeTicketIds, setOvertimeTicketIds] = useState<string[]>([]);
  const [overtimeStoppedAt, setOvertimeStoppedAt] = useState<string | null>(null);

  // 1. Live Operational Tickets Subscription (ONLY active/open tickets + optional 36h recent)
  useEffect(() => {
    const includeRecentCompleted = !isMinimalLiveRoute;
    const unsubscribeLive = subscribeToLiveTickets(
      currentBranch,
      includeRecentCompleted,
      (updated) => {
        setLiveTickets(updated);
      },
    );
    return () => unsubscribeLive();
  }, [currentBranch, isMinimalLiveRoute]);

  // 2. Operational Config Subscription (1 single doc for the active branch; skipped on TV Display)
  useEffect(() => {
    if (isDisplayRoute) return;

    const unsubscribeOps = subscribeToOperationalStatus(currentBranch, (data) => {
      let debriefInProgress = !!data.isDebriefInProgress;
      let debriefFrozen = data.debriefFrozenAt || null;
      let bengkelOpen = data.isBengkelOpen;

      // Auto-cleanup stale debrief from previous calendar days or > 12 hours old
      if (debriefInProgress && debriefFrozen) {
        const frozenDate = new Date(debriefFrozen);
        const now = new Date();
        const isPastDate =
          frozenDate.toDateString() !== now.toDateString() && frozenDate < now;
        const isStaleHours =
          now.getTime() - frozenDate.getTime() > 12 * 60 * 60 * 1000;

        if (isPastDate || isStaleHours) {
          console.warn(
            "Detected stale debrief session from previous day/time, auto-clearing debrief status in cloud.",
          );
          updateOperationalConfigInCloud(currentBranch, {
            isBengkelOpen: false,
            isDebriefInProgress: false,
            debriefFrozenAt: null,
          });
          debriefInProgress = false;
          debriefFrozen = null;
          bengkelOpen = false;
        }
      }

      setIsBengkelOpen(bengkelOpen);
      setIsOvertimeActive(data.isOvertimeActive);
      setIsDebriefInProgress(debriefInProgress);
      setDebriefFrozenAt(debriefFrozen);
      setOvertimeTicketIds(data.overtimeTicketIds || []);
      setOvertimeStoppedAt(data.overtimeStoppedAt || null);
    });

    return () => unsubscribeOps();
  }, [currentBranch, isDisplayRoute]);

  // 3. Hydrate cached historical tickets from IndexedDB immediately (0 Firestore reads)
  //    Only on routes that benefit from historical tickets (Dashboard, Reports, Performance)
  useEffect(() => {
    if (isDisplayRoute || isMechanicRoute || isStorageRoute || isSettingsRoute) {
      return;
    }
    let cancelled = false;
    readCachedBranchTickets(currentBranch).then((cached) => {
      if (!cancelled && cached && cached.length > 0) {
        setHistoryTickets(cached);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    currentBranch,
    isDisplayRoute,
    isMechanicRoute,
    isStorageRoute,
    isSettingsRoute,
  ]);

  // 4. Incremental Delta Sync for Historical Tickets (on demand for Reports / Performance / Debrief / DealPOS import)
  const handleSyncHistory = useCallback(
    async (forceFull: boolean = false) => {
      setIsSyncingHistory(true);
      try {
        const synced = await syncBranchTickets(currentBranch, { forceFull });
        setHistoryTickets(synced);
        hasSyncedHistoryRef.current = true;
      } catch (err) {
        console.error("Failed to sync branch historical tickets:", err);
      } finally {
        setIsSyncingHistory(false);
      }
    },
    [currentBranch],
  );

  // Trigger incremental history sync when visiting Reports or Performance
  useEffect(() => {
    if (!isReportsRoute && !isPerformanceRoute) return;
    handleSyncHistory(false);
  }, [isReportsRoute, isPerformanceRoute, handleSyncHistory]);

  // Keep local historyTickets immediately up-to-date when any ticket is mutated locally (e.g. write-offs)
  useEffect(() => {
    return subscribeLocalTicketMutations((ticketId, patch) => {
      setHistoryTickets((prev) => {
        if (prev.length === 0) return prev;
        let changed = false;
        const next = prev.map((t) => {
          if (t.id !== ticketId) return t;
          changed = true;
          const updated: any = {
            ...t,
            timestamps: { ...(t.timestamps || {}) },
          };
          for (const [k, v] of Object.entries(patch)) {
            if (k.startsWith("timestamps.")) {
              updated.timestamps[k.slice("timestamps.".length)] = v;
            } else if (v === "__DELETE_FIELD__") {
              delete updated[k];
            } else {
              updated[k] = v;
            }
          }
          return updated as Ticket;
        });
        return changed ? next : prev;
      });
    });
  }, []);

  // 5. Mechanics & Services (cached getDocs instead of permanent onSnapshot; skipped on TV Display)
  useEffect(() => {
    if (isDisplayRoute || isStorageRoute) return;
    let cancelled = false;
    const forceRefresh = isSettingsRoute;

    fetchMechanicsCached(forceRefresh).then((list) => {
      if (!cancelled) setMechanics(list);
    });
    if (!isPerformanceRoute) {
      fetchServicesCached(forceRefresh).then((list) => {
        if (!cancelled) setServices(list);
      });
    }

    return () => {
      cancelled = true;
    };
  }, [isDisplayRoute, isStorageRoute, isSettingsRoute, isPerformanceRoute]);

  // 6. Customers (ONLY loaded on Dashboard, Storage, Settings — via IndexedDB + delta sync)
  useEffect(() => {
    const needsCustomers =
      isDashboardRoute || isStorageRoute || isSettingsRoute;
    if (!needsCustomers) return;

    let cancelled = false;
    readCachedCustomers().then((cached) => {
      if (!cancelled && cached && cached.length > 0) {
        setCustomers(cached);
      }
    });

    if (!hasSyncedCustomersRef.current || isSettingsRoute) {
      hasSyncedCustomersRef.current = true;
      syncCustomersCached(false)
        .then((synced) => {
          if (!cancelled) setCustomers(synced);
        })
        .catch((err) => console.error("Failed syncing customers:", err));
    }

    return () => {
      cancelled = true;
    };
  }, [isDashboardRoute, isStorageRoute, isSettingsRoute]);

  // 7. Storage Slots (ONLY subscribed on PIK 2 when visiting /storage or /reports)
  useEffect(() => {
    if (currentBranch !== "pik") {
      setStorageSlots([]);
      return;
    }
    if (!isStorageRoute && !isReportsRoute) return;

    const unsubscribeStorage = subscribeToStorage((slots) => {
      setStorageSlots(slots);
      if (slots.length === 0) initializeStorageSlots();
    });
    return () => unsubscribeStorage();
  }, [currentBranch, isStorageRoute, isReportsRoute]);

  // 8. Ignored DealPOS IDs (ONLY loaded on Dashboard via IndexedDB + delta sync)
  useEffect(() => {
    if (!isDashboardRoute) return;
    let cancelled = false;

    readCachedIgnoredDealpos().then((cached) => {
      if (!cancelled && cached) {
        setIgnoredDealposIds(cached);
      }
    });

    if (!hasSyncedIgnoredRef.current) {
      hasSyncedIgnoredRef.current = true;
      syncIgnoredDealposCached(false)
        .then((synced) => {
          if (!cancelled) setIgnoredDealposIds(synced);
        })
        .catch((err) => console.error("Failed syncing ignored DealPOS:", err));
    }

    return () => {
      cancelled = true;
    };
  }, [isDashboardRoute]);

  // Merge historical tickets + live tickets (live tickets always override stale cached docs)
  const branchTickets = useMemo(() => {
    if (historyTickets.length === 0) return liveTickets;
    const map = new Map<string, Ticket>();
    historyTickets.forEach((t) => {
      if (t.branch === currentBranch) map.set(t.id, t);
    });
    liveTickets.forEach((t) => {
      if (t.branch === currentBranch) map.set(t.id, t);
    });
    return Array.from(map.values()).sort(
      (a, b) =>
        new Date(b.timestamps?.arrival || 0).getTime() -
        new Date(a.timestamps?.arrival || 0).getTime(),
    );
  }, [historyTickets, liveTickets, currentBranch]);

  // Check if any live ticket actually needs DealPOS GUID -> OrderNumber backfill
  const hasTicketsNeedingBackfill = useMemo(() => {
    return liveTickets.some((t) => {
      if (!t.dealposOrderId) return false;
      if (t.dealposOrderNumber && t.dealposOrderNumber !== "Terhubung") return false;
      if (backfilledTicketIdsRef.current.has(t.id)) return false;
      const cleanId = String(t.dealposOrderId).trim().replace(/^#+/, "");
      return (
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          cleanId,
        ) || cleanId.length > 20
      );
    });
  }, [liveTickets]);

  // Fetch DealPOS parked orders ONLY on Dashboard and ONLY when a ticket needs GUID backfill
  useEffect(() => {
    if (!isDashboardRoute || !hasTicketsNeedingBackfill) {
      return;
    }
    const fetchOrders = async () => {
      try {
        const res = await fetch(`/api/dealpos?branch=${currentBranch}`);
        if (res.ok) {
          const parsed = await res.json();
          const rawData = Array.isArray(parsed)
            ? parsed
            : parsed?.Data || parsed?.data || [];
          const formatted: any[] = [];
          const seenItems = new Set<string>();

          for (const entry of Array.isArray(rawData) ? rawData : []) {
            const rawNum = entry.Number || entry.ParkLabel || "";
            const formattedNum = rawNum
              ? String(rawNum).startsWith("#")
                ? String(rawNum)
                : `#${String(rawNum)}`
              : "";
            const orderId = formattedNum || entry.OrderID;
            if (!orderId) continue;

            const key = `${orderId}-${entry.Created}`;
            if (seenItems.has(key)) continue;
            seenItems.add(key);

            formatted.push({
              OrderID: entry.OrderID || "",
              Customer:
                entry.Customer?.Name || entry.CustomerName || "Walk-In Customer",
              Phone:
                entry.Phone ||
                entry.Contact ||
                entry.CustomerContact ||
                entry.CustomerMobile ||
                "",
              ParkLabel: entry.ParkLabel || "",
              Created: entry.Created || "",
              Number: entry.Number || entry.ParkLabel || "",
              Note: entry.Note || "",
              Variants: [],
            });
          }
          setDealposOrders(formatted);
        }
      } catch (e) {
        console.warn("Failed to fetch DealPOS orders for root backfilling:", e);
      }
    };
    fetchOrders();
    const interval = setInterval(fetchOrders, 180000);
    return () => clearInterval(interval);
  }, [currentBranch, isDashboardRoute, hasTicketsNeedingBackfill]);

  // Backfill live tickets missing dealposOrderNumber (Dashboard only)
  useEffect(() => {
    if (!isDashboardRoute || !liveTickets || liveTickets.length === 0) return;

    liveTickets.forEach(async (t) => {
      if (!t.dealposOrderId) return;
      if (t.dealposOrderNumber && t.dealposOrderNumber !== "Terhubung") return;
      if (backfilledTicketIdsRef.current.has(t.id)) return;

      const id = String(t.dealposOrderId).trim();
      const cleanId = id.replace(/^#+/, "");
      const isGuid =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          cleanId,
        ) || cleanId.length > 20;

      let targetOrderNumber = "";

      if (!isGuid && cleanId) {
        targetOrderNumber = cleanId;
      } else if (isGuid && dealposOrders.length > 0) {
        const match = dealposOrders.find((o) => o.OrderID === id);
        if (match) {
          const matchedNum = (match.Number || match.ParkLabel || "")
            .replace(/^#+/, "")
            .trim();
          if (matchedNum) {
            targetOrderNumber = matchedNum;
          }
        }
      }

      if (targetOrderNumber && targetOrderNumber !== t.dealposOrderNumber) {
        backfilledTicketIdsRef.current.add(t.id);
        try {
          console.log(
            `[Backfill] Ticket ${t.id} -> setting dealposOrderNumber to ${targetOrderNumber}`,
          );
          await updateTicketInCloud(t.id, {
            dealposOrderNumber: targetOrderNumber,
          });
        } catch (e) {
          console.error(`[Backfill] Failed to update ticket ${t.id}:`, e);
          backfilledTicketIdsRef.current.delete(t.id);
        }
      }
    });
  }, [liveTickets, dealposOrders, isDashboardRoute]);

  const branchMechanics = useMemo(() => {
    return mechanics.filter((m) => m.branches.includes(currentBranch));
  }, [mechanics, currentBranch]);

  const branchServices = useMemo(() => {
    return services.filter((s) => s.branches.includes(currentBranch));
  }, [services, currentBranch]);

  const isActionProhibitedForAdmin = (ticketId?: string) => {
    if (debriefFrozenAt || isDebriefInProgress) {
      return true;
    }
    if (!isBengkelOpen && !isOvertimeActive) {
      return true;
    }
    if (isOvertimeActive) {
      if (!ticketId) {
        return true; // Cannot add new tickets during overtime
      }
      const ids = Array.isArray(overtimeTicketIds) ? overtimeTicketIds : [];
      return !ids.includes(ticketId);
    }
    return false;
  };

  const addTicket = async (
    name: string,
    phone: string,
    unit: string,
    svcs: string[],
    notes: string,
    customerId?: string,
    dealposOrderId?: string,
    flags?: flag_type[],
    serviceSkuCodes?: string[],
    dealposOrderNumber?: string,
  ) => {
    if (isActionProhibitedForAdmin()) {
      console.warn("Action blocked: operational state is locked/frozen");
      return;
    }
    const upsertedCustomer = await addTicketToCloud(
      currentBranch,
      name,
      phone,
      unit,
      svcs,
      notes,
      customerId,
      dealposOrderId,
      flags,
      serviceSkuCodes,
      dealposOrderNumber,
    );
    if (upsertedCustomer) {
      setCustomers((prev) => {
        const exists = prev.some((c) => c.id === upsertedCustomer.id);
        const next = exists
          ? prev.map((c) => (c.id === upsertedCustomer.id ? upsertedCustomer : c))
          : [...prev, upsertedCustomer];
        return next.sort((a, b) => a.name.localeCompare(b.name));
      });
    }
  };

  const [mechanicPauseWarning, setMechanicPauseWarning] = useState<{
    isOpen: boolean;
    mechanicName: string;
    onConfirm: () => void;
  } | null>(null);

  const updateTicketStatus = (
    id: string,
    status: TicketStatus,
    mechanic?: string,
    notes?: string,
    reason?: string,
    followUpResult?: string,
    followUpPhotoUrl?: string,
  ) => {
    if (isActionProhibitedForAdmin(id)) {
      console.warn("Action blocked: ticket is locked/frozen");
      return;
    }
    const ticketToUpdate = branchTickets.find((t) => t.id === id);
    if (!ticketToUpdate) return;

    const targetMechanic =
      mechanic || ticketToUpdate.mechanic || ticketToUpdate.overtimeMechanic;

    if (status === "active" && targetMechanic) {
      const existingActiveTickets = branchTickets.filter(
        (t) =>
          t.id !== id &&
          t.status === "active" &&
          (t.mechanic === targetMechanic ||
            t.overtimeMechanic === targetMechanic),
      );

      if (existingActiveTickets.length > 0) {
        setMechanicPauseWarning({
          isOpen: true,
          mechanicName: targetMechanic,
          onConfirm: () => {
            existingActiveTickets.forEach((otherTicket) => {
              updateTicketStatusInCloud(
                otherTicket.id,
                otherTicket,
                "pending",
                undefined,
                undefined,
                "Tunda otomatis (memulai pekerjaan lain)",
              );
            });
            updateTicketStatusInCloud(
              id,
              ticketToUpdate,
              status,
              mechanic,
              notes,
              reason,
              followUpResult,
              followUpPhotoUrl,
            );
          },
        });
        return;
      }
    }

    updateTicketStatusInCloud(
      id,
      ticketToUpdate,
      status,
      mechanic,
      notes,
      reason,
      followUpResult,
      followUpPhotoUrl,
    );
  };

  const updateTicketServices = (
    id: string,
    serviceTypes: string[],
    notes?: string,
  ) => {
    if (isActionProhibitedForAdmin(id)) {
      console.warn("Action blocked: ticket is locked/frozen");
      return;
    }
    updateTicketServicesInCloud(id, serviceTypes, notes);
  };

  const connectTicketToDealpos = (
    id: string,
    dealposOrderId: string,
    customerName?: string,
    phone?: string,
    serviceSkuCodes?: string[],
    flags?: flag_type[],
    dealposOrderNumber?: string,
  ) => {
    if (isActionProhibitedForAdmin(id)) {
      console.warn("Action blocked: ticket is locked/frozen");
      return;
    }
    connectTicketToDealposOrderIdInCloud(
      id,
      dealposOrderId,
      customerName,
      phone,
      serviceSkuCodes,
      flags,
      dealposOrderNumber,
    );
  };

  const handleIgnoreDealposId = async (orderId: string) => {
    await ignoreDealposOrderIdInCloud(orderId);
    setIgnoredDealposIds((prev) =>
      prev.includes(orderId) ? prev : [...prev, orderId],
    );
  };

  // Settings Handlers (optimistically sync React state so Settings updates instantly without live listeners)
  const handleAddMechanic = async (name: string, branches: Branch[]) => {
    const created = await addMechanicToCloud(name, branches);
    if (created) {
      setMechanics((prev) => [...prev.filter((m) => m.id !== created.id), created]);
    }
  };
  const handleUpdateMechanic = async (
    id: string,
    name: string,
    branches: Branch[],
  ) => {
    await updateMechanicInCloud(id, name, branches);
    setMechanics((prev) =>
      prev.map((m) => (m.id === id ? { ...m, name, branches } : m)),
    );
  };
  const handleRemoveMechanic = async (id: string) => {
    await removeMechanicFromCloud(id);
    setMechanics((prev) => prev.filter((m) => m.id !== id));
  };

  const handleAddService = async (name: string, branches: Branch[]) => {
    const created = await addServiceToCloud(name, branches);
    if (created) {
      setServices((prev) => [...prev, created]);
    }
  };
  const handleUpdateService = async (
    id: string,
    name: string,
    branches: Branch[],
  ) => {
    await updateServiceInCloud(id, name, branches);
    setServices((prev) =>
      prev.map((s) => (s.id === id ? { ...s, name, branches } : s)),
    );
  };
  const handleRemoveService = async (id: string) => {
    await removeServiceFromCloud(id);
    setServices((prev) => prev.filter((s) => s.id !== id));
  };

  const handleUpdateCustomer = async (
    id: string,
    name: string,
    phone: string,
    bikes: string[],
  ) => {
    await updateCustomerInCloud(id, name, phone, bikes);
    setCustomers((prev) =>
      prev
        .map((c) => (c.id === id ? { ...c, name, phone, bikes } : c))
        .sort((a, b) => a.name.localeCompare(b.name)),
    );
  };
  const handleRemoveCustomer = async (id: string) => {
    await removeCustomerFromCloud(id);
    setCustomers((prev) => prev.filter((c) => c.id !== id));
  };

  const isStoppingOvertime = useRef(false);

  const handleStopOvertime = useCallback(async () => {
    if (isStoppingOvertime.current) return;
    isStoppingOvertime.current = true;
    try {
      const waitingOvertimeTickets = liveTickets.filter(
        (t) =>
          t.branch === currentBranch &&
          t.status === "waiting" &&
          t.overtimeMechanic,
      );
      for (const t of waitingOvertimeTickets) {
        await updateTicketInCloud(t.id, { overtimeMechanic: null });
      }

      await updateOperationalConfigInCloud(currentBranch, {
        isOvertimeActive: false,
        isBengkelOpen: false,
        overtimeStoppedAt: new Date().toISOString(),
      });
    } catch (err) {
      console.error("Failed to stop overtime:", err);
    }
  }, [currentBranch, liveTickets]);

  useEffect(() => {
    if (!isOvertimeActive) {
      isStoppingOvertime.current = false;
    }
  }, [isOvertimeActive]);

  // Auto-finish overtime when all selected overtime tickets are finished
  useEffect(() => {
    if (
      isOvertimeActive &&
      overtimeTicketIds &&
      overtimeTicketIds.length > 0 &&
      liveTickets.length > 0 &&
      !isStoppingOvertime.current
    ) {
      const selectedTickets = liveTickets.filter((t) =>
        overtimeTicketIds.includes(t.id),
      );
      if (selectedTickets.length > 0) {
        const activeOvertimeTickets = selectedTickets.filter(
          (t) =>
            t.status === "active" ||
            t.status === "waiting" ||
            t.status === "pending",
        );
        if (activeOvertimeTickets.length === 0) {
          console.log(
            "All selected overtime tickets are completed! Auto-finishing overtime...",
          );
          handleStopOvertime();
        }
      }
    }
  }, [liveTickets, isOvertimeActive, overtimeTicketIds, handleStopOvertime]);

  const ensureHistoryLoaded = useCallback(() => {
    if (!hasSyncedHistoryRef.current && !isSyncingHistory) {
      handleSyncHistory(false);
    }
  }, [handleSyncHistory, isSyncingHistory]);

  return (
    <>
      <Layout currentBranch={currentBranch} onSwitchBranch={onSwitchBranch}>
        <Routes>
          <Route
            path="/"
            element={
              <Dashboard
                tickets={branchTickets}
                mechanics={branchMechanics}
                services={branchServices}
                customers={customers}
                addTicket={addTicket}
                updateTicketStatus={updateTicketStatus}
                updateTicketServices={updateTicketServices}
                connectTicketToDealpos={connectTicketToDealpos}
                currentBranch={currentBranch}
                ignoredDealposIds={ignoredDealposIds}
                onIgnoreDealposId={handleIgnoreDealposId}
                onEnsureHistoryLoaded={ensureHistoryLoaded}
                isBengkelOpen={isBengkelOpen}
                isOvertimeActive={isOvertimeActive}
                isDebriefInProgress={isDebriefInProgress}
                debriefFrozenAt={debriefFrozenAt}
                overtimeTicketIds={overtimeTicketIds}
                overtimeStoppedAt={overtimeStoppedAt}
                onToggleBengkelOpen={async (isOpen) => {
                  await updateOperationalConfigInCloud(currentBranch, {
                    isBengkelOpen: isOpen,
                    isOvertimeActive: false,
                    isDebriefInProgress: false,
                    debriefFrozenAt: null,
                    overtimeTicketIds: [],
                    overtimeStoppedAt: null,
                  });
                }}
                onToggleOvertime={(isOvertime) =>
                  toggleOvertimeInCloud(currentBranch, isOvertime)
                }
                onStopOvertime={handleStopOvertime}
              />
            }
          />
          <Route
            path="/mechanic"
            element={
              <MechanicMode
                tickets={liveTickets}
                mechanics={branchMechanics}
                services={branchServices}
                updateTicketStatus={updateTicketStatus}
                updateTicketServices={updateTicketServices}
                isDebriefInProgress={isDebriefInProgress}
                isBengkelOpen={isBengkelOpen}
                isOvertimeActive={isOvertimeActive}
                overtimeTicketIds={overtimeTicketIds}
                onStopOvertime={handleStopOvertime}
              />
            }
          />

          {currentBranch === "pik" && (
            <Route
              path="/storage"
              element={
                <StorageMode slots={storageSlots} customers={customers} />
              }
            />
          )}

          <Route
            path="/display"
            element={
              <CustomerDisplay tickets={liveTickets} branch={currentBranch} />
            }
          />
          <Route
            path="/reports"
            element={
              <Reports
                tickets={branchTickets}
                storageSlots={storageSlots}
                currentBranch={currentBranch}
                isBengkelOpen={isBengkelOpen}
                isOvertimeActive={isOvertimeActive}
                isDebriefInProgress={isDebriefInProgress}
                debriefFrozenAt={debriefFrozenAt}
                overtimeTicketIds={overtimeTicketIds}
                overtimeStoppedAt={overtimeStoppedAt}
                isSyncing={isSyncingHistory}
                onRefreshData={() => handleSyncHistory(true)}
              />
            }
          />
          <Route
            path="/performance"
            element={
              <Performance
                tickets={branchTickets}
                mechanics={branchMechanics}
                currentBranch={currentBranch}
                isSyncing={isSyncingHistory}
                onRefreshData={() => handleSyncHistory(true)}
              />
            }
          />
          <Route
            path="/settings"
            element={
              <Settings
                currentBranch={currentBranch}
                mechanics={mechanics}
                services={services}
                customers={customers}
                onAddMechanic={handleAddMechanic}
                onUpdateMechanic={handleUpdateMechanic}
                onRemoveMechanic={handleRemoveMechanic}
                onAddService={handleAddService}
                onUpdateService={handleUpdateService}
                onRemoveService={handleRemoveService}
                onUpdateCustomer={handleUpdateCustomer}
                onRemoveCustomer={handleRemoveCustomer}
              />
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Layout>

      {mechanicPauseWarning && (
        <MechanicPauseWarningModal
          isOpen={mechanicPauseWarning.isOpen}
          onClose={() => setMechanicPauseWarning(null)}
          mechanicName={mechanicPauseWarning.mechanicName}
          onConfirm={mechanicPauseWarning.onConfirm}
        />
      )}
    </>
  );
};

const MainWorkspace: React.FC = () => {
  const [currentBranch, setCurrentBranch] = useState<Branch | null>(() => {
    try {
      return localStorage.getItem(
        "daily_bike_selected_branch",
      ) as Branch | null;
    } catch (e) {
      console.warn("LocalStorage access failed (Security restricted?)", e);
      return null;
    }
  });

  const handleBranchSelect = (branch: Branch) => {
    setCurrentBranch(branch);
    try {
      localStorage.setItem("daily_bike_selected_branch", branch);
    } catch (e) {
      console.warn("Could not save branch to LocalStorage", e);
    }
  };

  const handleSwitchBranch = () => {
    setCurrentBranch(null);
    try {
      localStorage.removeItem("daily_bike_selected_branch");
    } catch (e) {
      console.warn("Could not clear branch from LocalStorage", e);
    }
  };

  if (!currentBranch) {
    return <BranchSelection onSelect={handleBranchSelect} />;
  }

  return (
    <BranchWorkspace
      key={currentBranch}
      currentBranch={currentBranch}
      onSwitchBranch={handleSwitchBranch}
    />
  );
};

function App() {
  return (
    <Router>
      <Routes>
        {/* Public Route for Storage Form — mounts with ZERO Firestore reads */}
        <Route path="/inquiry" element={<StorageFormPage />} />

        {/* Main App Routes */}
        <Route path="*" element={<MainWorkspace />} />
      </Routes>
    </Router>
  );
}

export default App;
