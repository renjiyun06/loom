import { cronJobs } from 'convex/server';
import { internal } from '../../convex/_generated/api';

const crons = cronJobs();
crons.daily('intel-history-prune', { hourUTC: 4, minuteUTC: 30 }, internal.intelHistory.prune, {});
export default crons;
