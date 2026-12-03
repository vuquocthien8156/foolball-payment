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

const AUTO_REASON = "Hệ thống tự động đánh dấu (Super Admin - tiền đã nằm trong tài khoản nền tảng)";

// Mark PENDING shares that belong to the super admin as PAID (channel MANUAL, SYSTEM_AUTO),
// the same way new matches do it. MANUAL means "no money entered the bank", so the
// settlement math and the bank balance ledger are not changed by this script.
// Shares attached to an open PayOS order (orderCode set) are skipped and listed.
async function runMigration({ apply = false } = {}) {
  console.log(`\n=== Mark super admin PENDING shares as PAID [Apply: ${apply}] ===\n`);

  const ownersSnap = await db.collection("platformAccounts").where("role", "==", "owner").get();
  const ownerUids = new Set(ownersSnap.docs.map((doc) => doc.id));
  const membersSnap = await db.collection("members").get();
  const superAdminMemberIds = new Set(membersSnap.docs
    .filter((doc) => doc.data().isPlatformOwner || (doc.data().accountUid && ownerUids.has(doc.data().accountUid)))
    .map((doc) => doc.id));
  console.log(`Owners: ${ownerUids.size}, super admin members: ${superAdminMemberIds.size}\n`);
  if (superAdminMemberIds.size === 0) return;

  // SetupMatch can only detect the super admin through member.isPlatformOwner when a
  // manager (not the super admin) creates the match, so set the flag on linked members.
  const unflagged = membersSnap.docs.filter((doc) => superAdminMemberIds.has(doc.id) && !doc.data().isPlatformOwner);
  for (const doc of unflagged) console.log(`FLAG members/${doc.id} isPlatformOwner=true (accountUid=${doc.data().accountUid})`);
  if (apply && unflagged.length > 0) {
    const flagBatch = db.batch();
    unflagged.forEach((doc) => flagBatch.update(doc.ref, { isPlatformOwner: true, updatedAt: FieldValue.serverTimestamp() }));
    await flagBatch.commit();
    console.log(`Flagged ${unflagged.length} members.\n`);
  }

  const snap = await db.collectionGroup("shares").where("status", "==", "PENDING").get();
  const candidates = snap.docs.filter((doc) => superAdminMemberIds.has(doc.data().memberId));
  const skipped = candidates.filter((doc) => doc.data().orderCode);
  const targets = candidates.filter((doc) => !doc.data().orderCode);

  console.log(`Scanned ${snap.size} PENDING shares, ${targets.length} to mark PAID, ${skipped.length} skipped (open PayOS order).\n`);
  for (const doc of targets) {
    const data = doc.data();
    console.log(`MARK ${doc.ref.path} member=${data.memberId} amount=${data.amount}`);
  }
  for (const doc of skipped) {
    const data = doc.data();
    console.log(`SKIP ${doc.ref.path} member=${data.memberId} amount=${data.amount} orderCode=${data.orderCode}`);
  }

  if (!apply || targets.length === 0) return;

  const nowIso = new Date().toISOString();
  for (let i = 0; i < targets.length; i += 400) {
    const batch = db.batch();
    targets.slice(i, i + 400).forEach((doc) => {
      batch.update(doc.ref, {
        status: "PAID",
        channel: "MANUAL",
        paidMethod: "SYSTEM_AUTO",
        paidReason: AUTO_REASON,
        paidByName: "Hệ thống (System)",
        paidByUid: "system",
        paidAt: nowIso,
        paymentHistory: FieldValue.arrayUnion({
          status: "PAID",
          method: "SYSTEM_AUTO",
          reason: AUTO_REASON,
          actorName: "Hệ thống",
          actorUid: "system",
          timestamp: nowIso,
        }),
        updatedAt: FieldValue.serverTimestamp(),
      });
    });
    await batch.commit();
  }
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
