const admin = require("firebase-admin");
const path = require("path");
const fs = require("fs");

// Initialize Firebase Admin SDK if not already initialized
if (admin.apps.length === 0) {
  const serviceAccountPath = path.join(__dirname, "../foolball-payment-firebase-adminsdk-fbsvc-24ed542325.json");
  if (fs.existsSync(serviceAccountPath)) {
    const serviceAccount = require(serviceAccountPath);
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount)
    });
  } else {
    admin.initializeApp();
  }
}

const db = admin.firestore();
const { FieldValue } = admin.firestore;

// Round non-integer PENDING share amounts to whole VND so they can be paid via PayOS.
async function runMigration({ apply = false } = {}) {
  console.log(`\n=== Round PENDING share amounts [Apply: ${apply}] ===\n`);

  const snap = await db.collectionGroup("shares").where("status", "==", "PENDING").get();
  const targets = snap.docs.filter((doc) => {
    const amount = doc.data().amount;
    return typeof amount === "number" && !Number.isInteger(amount);
  });

  console.log(`Scanned ${snap.size} PENDING shares, ${targets.length} with non-integer amount.\n`);

  for (const doc of targets) {
    const data = doc.data();
    console.log(`${doc.ref.path} group=${data.groupId} member=${data.memberId}: ${data.amount} -> ${Math.round(data.amount)}`);
  }

  if (!apply || targets.length === 0) return;

  const batch = db.batch();
  targets.forEach((doc) => {
    const data = doc.data();
    const update = { amount: Math.round(data.amount), updatedAt: FieldValue.serverTimestamp() };
    if (Array.isArray(data.expenseBreakdown)) {
      update.expenseBreakdown = data.expenseBreakdown.map((item) =>
        typeof item?.amount === "number" ? { ...item, amount: Math.round(item.amount) } : item
      );
    }
    batch.update(doc.ref, update);
  });
  await batch.commit();
  console.log(`\nUpdated ${targets.length} shares.`);
}

if (require.main === module) {
  const apply = process.argv.slice(2).includes("--apply");

  runMigration({ apply })
    .then(() => {
      console.log("\nMigration completed successfully.");
      process.exit(0);
    })
    .catch(err => {
      console.error("\nMigration failed:", err);
      process.exit(1);
    });
}

module.exports = { runMigration };
