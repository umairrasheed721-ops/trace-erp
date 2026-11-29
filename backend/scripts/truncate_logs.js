const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

console.log('🗑️ --- WHATSAPP MESSAGES LOG TRUNCATION --- 🔍');

const isProduction = process.env.NODE_ENV === 'production' || 
                     process.env.RAILWAY_ENVIRONMENT !== undefined ||
                     process.env.BOT_ENABLED === 'true';

const defaultDbPath = isProduction 
  ? '/app/data/trace_erp.db' 
  : path.join(__dirname, '..', 'trace_erp.db');
const DB_PATH = path.resolve(process.env.DB_PATH || defaultDbPath);

function getFileSizeMB(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return (stat.size / (1024 * 1024)).toFixed(3);
  } catch (e) {
    return '0.000';
  }
}

if (fs.existsSync(DB_PATH)) {
  const initialSize = getFileSizeMB(DB_PATH);
  console.log(`🔌 Connected to database: ${DB_PATH}`);
  console.log(`📊 Initial DB File Size: ${initialSize} MB`);

  try {
    const db = new DatabaseSync(DB_PATH);
    
    // 1. Cap system_logs to newest 5,000 rows (prevents multi-GB SQLite bloat)
    let deletedTotal = 0;
    try {
      const sysCount = db.prepare('SELECT COUNT(*) as count FROM system_logs').get()?.count || 0;
      if (sysCount > 5000) {
        const res = db.prepare('DELETE FROM system_logs WHERE id NOT IN (SELECT id FROM system_logs ORDER BY id DESC LIMIT 5000)').run();
        deletedTotal += res.changes;
        console.log(`✅ Trimmed ${res.changes.toLocaleString()} stale system_logs rows (kept newest 5,000).`);
      }
    } catch (_) {}

    // 2. Truncate legacy whatsapp_messages older than 15 days if any exist
    try {
      const res = db.prepare("DELETE FROM whatsapp_messages WHERE created_at < datetime('now', '+5 hours', '-15 days')").run();
      deletedTotal += res.changes;
      if (res.changes > 0) console.log(`✅ Deleted ${res.changes.toLocaleString()} old whatsapp_messages rows.`);
    } catch (_) {}

    if (deletedTotal === 0) {
      console.log('ℹ️ No stale log rows to truncate.');
      process.exit(0);
    }

    // Run VACUUM to reclaim space from deleted records
    console.log('🧹 Reclaiming empty space via database VACUUM...');
    const start = Date.now();
    db.exec('VACUUM;');
    const duration = ((Date.now() - start) / 1000).toFixed(2);
    console.log(`✅ VACUUM completed in ${duration} seconds.`);

    const finalSize = getFileSizeMB(DB_PATH);
    const reclaimed = (parseFloat(initialSize) - parseFloat(finalSize)).toFixed(3);
    console.log(`📊 Final DB File Size: ${finalSize} MB`);
    console.log(`🎉 Space reclaimed: ${reclaimed} MB`);

  } catch (err) {
    console.error('❌ Truncation and vacuum operation failed:', err.message);
  }
} else {
  console.log(`⚠️ Database file not found at: ${DB_PATH}`);
}
