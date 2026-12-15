import { useCallback, useEffect, useState } from 'react';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  onSnapshot,
} from 'firebase/firestore';
import { db } from '../firebase/config';
import {
  SavedVehicle,
  UsedVehicle,
  buildUsedBeforeVehicles,
  filterSavedVehicles,
  filterUsedVehicles,
  formatShortVehicleDate,
  matchSavedVehicleByName,
  normalizeVehicleNumber,
  vehicleNumberKey,
} from '../utils/vehicles';

export type { SavedVehicle, UsedVehicle };
export {
  buildUsedBeforeVehicles,
  filterSavedVehicles,
  filterUsedVehicles,
  formatShortVehicleDate,
  matchSavedVehicleByName,
  normalizeVehicleNumber,
  vehicleNumberKey,
};

export function useVehicles(enabled: boolean) {
  const [vehicles, setVehicles] = useState<SavedVehicle[]>([]);

  useEffect(() => {
    if (!enabled) return;
    const unsub = onSnapshot(
      collection(db, 'vehicles'),
      (snap) => {
        const list: SavedVehicle[] = [];
        snap.forEach((d) => {
          const data = d.data() as any;
          const name = String(data?.name || '').trim();
          const number = normalizeVehicleNumber(data?.number);
          const numberKey = String(data?.numberKey || vehicleNumberKey(number));
          if (!name || !number || !numberKey) return;
          list.push({
            id: d.id,
            name,
            number,
            numberKey,
            createdBy: String(data?.createdBy || ''),
            createdAt: String(data?.createdAt || ''),
          });
        });
        list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
        setVehicles(list);
      },
      (err) => {
        console.warn('vehicles listener error:', err?.message || err);
      }
    );
    return () => unsub();
  }, [enabled]);

  const addVehicle = useCallback(
    async (input: { name: string; number: string; createdBy: string }): Promise<SavedVehicle> => {
      const cleanName = input.name.trim().replace(/\s+/g, ' ');
      const cleanNum = normalizeVehicleNumber(input.number);
      const key = vehicleNumberKey(cleanNum);
      if (!cleanName) throw new Error('Enter a vehicle name.');
      if (!cleanNum || !key) throw new Error('Enter a vehicle number.');

      const dup = vehicles.find((v) => v.numberKey === key);
      if (dup) {
        throw new Error(`Already saved as ${dup.name}`);
      }

      const now = new Date().toISOString();
      const payload = {
        name: cleanName,
        number: cleanNum,
        numberKey: key,
        createdBy: input.createdBy,
        createdAt: now,
      };
      const ref = await addDoc(collection(db, 'vehicles'), payload);
      return { id: ref.id, ...payload };
    },
    [vehicles]
  );

  const deleteVehicle = useCallback(async (id: string) => {
    await deleteDoc(doc(db, 'vehicles', id));
  }, []);

  return { vehicles, addVehicle, deleteVehicle };
}
