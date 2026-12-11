import { defineSchema } from 'convex/server';
import upstream from '../../convex/schema';

const { intelHistory, intelHistoryAppendLocks, intelHistoryRetractions, userPreferences } = upstream.tables;
export default defineSchema({ intelHistory, intelHistoryAppendLocks, intelHistoryRetractions, userPreferences });
