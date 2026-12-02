import type { Db } from '../db/client.js';
import { readSettings } from '../settings.js';

/** Whether NY DOL work-search tracking is switched on. */
export const dolOn = (db: Pick<Db, 'select'>): boolean => readSettings(db).dol.enabled;
