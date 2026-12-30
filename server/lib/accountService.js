const { randomBytes, randomInt, createHash } = require("node:crypto");
const { groupIdOf, groupKindOf } = require("./groups");

const INTERNAL_EMAIL_DOMAIN = "acct.bunpay.local";
const TEMP_PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
const INVITES_COLLECTION = "memberInvites";
const USERNAMES_COLLECTION = "usernames";
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const httpError = (status, code, extra = {}) =>
  Object.assign(new Error(code), { status, payload: { error: code, ...extra } });

const hashToken = (token) => createHash("sha256").update(String(token)).digest("hex");
const normalizeUsername = (value) => (typeof value === "string" ? value.trim().toLowerCase() : "");
const isValidUsername = (value) => /^[a-z0-9._-]{3,30}$/.test(normalizeUsername(value));
const isValidPassword = (value) => typeof value === "string" && value.length >= 8 && value.length <= 128;
const isValidName = (value) => typeof value === "string" && value.trim().length >= 1 && value.trim().length <= 60;
const isInternalEmail = (email) => typeof email === "string" && email.toLowerCase().endsWith(`@${INTERNAL_EMAIL_DOMAIN}`);
const toAuthEmail = (username) => `${normalizeUsername(username)}@${INTERNAL_EMAIL_DOMAIN}`;

function generateTempPassword(length = 8) {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += TEMP_PASSWORD_ALPHABET[randomInt(TEMP_PASSWORD_ALPHABET.length)];
  }
  return out;
}

function suggestUsername(name = "") {
  const base = String(name)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9._-]+/g, "")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 24);
  return base.length >= 3 ? base : `${base || "mem"}${randomInt(100, 999)}`;
}

async function hasDuplicateAccountInGroup(db, groupId, accountUid, excludeMemberId) {
  const snap = await db.collection("members").where("accountUid", "==", accountUid).get();
  return snap.docs.some((d) => d.id !== excludeMemberId && groupIdOf(d.data()) === groupId);
}

async function getMemberInGroup(db, groupId, memberId) {
  const ref = db.collection("members").doc(memberId);
  const snap = await ref.get();
  if (!snap.exists || groupIdOf(snap.data()) !== groupId) {
    throw httpError(404, "MEMBER_NOT_FOUND");
  }
  return { ref, data: snap.data() };
}

function deriveMemberAccountStatus(accountData) {
  if (!accountData) return "unlinked";
  if (accountData.status !== "active") return "disabled";
  if (accountData.mustChangePassword === true) return "pending_first_login";
  return "active";
}

function sanitizeAccountForClient(uid, data = {}) {
  const hasRealEmail = Boolean(data.email && !isInternalEmail(data.email));
  return {
    uid,
    username: data.username || null,
    email: hasRealEmail ? data.email : null,
    hasRealEmail,
    displayName: data.displayName || data.username || data.email || "",
    avatarUrl: data.avatarUrl || null,
    phone: data.phone || null,
    role: data.role || "member",
    status: data.status || "active",
    mustChangePassword: Boolean(data.mustChangePassword),
  };
}

async function createMemberAccountForMember({
  db,
  auth,
  FieldValue,
  groupId,
  memberId,
  username: rawUsername,
  displayName: rawDisplayName,
  password: rawPassword,
  mustChangePassword = true,
  createdBy,
}) {
  const username = normalizeUsername(rawUsername);
  if (!isValidUsername(username)) throw httpError(400, "INVALID_USERNAME");

  const { ref: memberRef, data: memberData } = await getMemberInGroup(db, groupId, memberId);
  if (memberData.accountUid) throw httpError(409, "MEMBER_ALREADY_LINKED");

  const displayName = isValidName(rawDisplayName) ? rawDisplayName.trim() : (memberData.name || username);
  const password = rawPassword !== undefined ? rawPassword : generateTempPassword(8);
  if (!isValidPassword(password)) throw httpError(400, "INVALID_PASSWORD");

  const usernameRef = db.collection(USERNAMES_COLLECTION).doc(username);
  const existingUsername = await usernameRef.get();
  if (existingUsername.exists) throw httpError(409, "USERNAME_EXISTS");

  const authEmail = toAuthEmail(username);
  let user;
  try {
    user = await auth.createUser({ email: authEmail, displayName, password });
  } catch (err) {
    if (err.code === "auth/email-already-exists") throw httpError(409, "USERNAME_EXISTS");
    throw httpError(500, "PROVISION_FAILED");
  }

  try {
    await db.runTransaction(async (tx) => {
      const [uSnap, mSnap] = await Promise.all([tx.get(usernameRef), tx.get(memberRef)]);
      if (uSnap.exists) throw httpError(409, "USERNAME_EXISTS");
      if (!mSnap.exists || groupIdOf(mSnap.data()) !== groupId) throw httpError(404, "MEMBER_NOT_FOUND");
      if (mSnap.data().accountUid) throw httpError(409, "MEMBER_ALREADY_LINKED");

      const ts = FieldValue.serverTimestamp();
      tx.set(usernameRef, { uid: user.uid, createdAt: ts });
      tx.set(db.collection("platformAccounts").doc(user.uid), {
        username,
        email: authEmail,
        displayName,
        role: "member",
        status: "active",
        mustChangePassword: Boolean(mustChangePassword),
        createdBy: createdBy || user.uid,
        createdAt: ts,
        updatedAt: ts,
      });
      tx.update(memberRef, {
        accountUid: user.uid,
        updatedAt: ts,
      });
    });
  } catch (err) {
    try { await auth.deleteUser(user.uid); } catch { console.error("Rollback deleteUser failed"); }
    if (err.status) throw err;
    throw httpError(500, "PROVISION_FAILED");
  }

  return {
    uid: user.uid,
    username,
    displayName,
    role: "member",
    mustChangePassword: Boolean(mustChangePassword),
    ...(rawPassword === undefined ? { tempPassword: password } : {}),
  };
}

async function linkExistingAccountToMember({ db, FieldValue, groupId, memberId, targetUid, updatedBy }) {
  if (typeof targetUid !== "string" || !targetUid.trim()) throw httpError(400, "INVALID_ACCOUNT");
  const uid = targetUid.trim();

  const accSnap = await db.collection("platformAccounts").doc(uid).get();
  if (!accSnap.exists || accSnap.data().status !== "active") throw httpError(404, "ACCOUNT_NOT_FOUND");

  const { ref: memberRef, data: memberData } = await getMemberInGroup(db, groupId, memberId);
  if (memberData.accountUid && memberData.accountUid !== uid) throw httpError(409, "MEMBER_ALREADY_LINKED");

  if (await hasDuplicateAccountInGroup(db, groupId, uid, memberId)) {
    throw httpError(409, "ACCOUNT_ALREADY_LINKED_IN_GROUP");
  }

  const accData = accSnap.data();
  await memberRef.update({
    accountUid: uid,
    accountAvatarUrl: accData.avatarUrl || FieldValue.delete(),
    updatedAt: FieldValue.serverTimestamp(),
    ...(updatedBy ? { updatedBy } : {}),
  });

  return {
    uid,
    account: sanitizeAccountForClient(uid, accData),
  };
}

async function unlinkAccountFromMember({ db, FieldValue, groupId, memberId, updatedBy }) {
  const { ref: memberRef } = await getMemberInGroup(db, groupId, memberId);
  await memberRef.update({
    accountUid: FieldValue.delete(),
    accountAvatarUrl: FieldValue.delete(),
    updatedAt: FieldValue.serverTimestamp(),
    ...(updatedBy ? { updatedBy } : {}),
  });
  return { ok: true };
}

async function resetMemberAccountPassword({ db, auth, FieldValue, groupId, memberId, callerRole, resetBy }) {
  const { data: memberData } = await getMemberInGroup(db, groupId, memberId);
  const uid = memberData.accountUid;
  if (!uid) throw httpError(404, "MEMBER_NOT_LINKED");

  const accRef = db.collection("platformAccounts").doc(uid);
  const accSnap = await accRef.get();
  if (!accSnap.exists) throw httpError(404, "ACCOUNT_NOT_FOUND");
  const acc = accSnap.data();

  if (acc.role !== "member" && callerRole !== "owner") {
    throw httpError(403, "CANNOT_RESET_STAFF_PASSWORD");
  }

  const tempPassword = generateTempPassword(8);
  await auth.updateUser(uid, { password: tempPassword });
  await auth.revokeRefreshTokens(uid);
  await accRef.update({
    mustChangePassword: true,
    passwordResetAt: FieldValue.serverTimestamp(),
    passwordResetBy: resetBy || null,
    updatedAt: FieldValue.serverTimestamp(),
  });

  return {
    uid,
    username: acc.username || null,
    displayName: acc.displayName || memberData.name || "",
    tempPassword,
  };
}

async function changeAccountUsername({ db, auth, FieldValue, uid, newUsername: rawUsername }) {
  const newUsername = normalizeUsername(rawUsername);
  if (!isValidUsername(newUsername)) throw httpError(400, "INVALID_USERNAME");

  const accRef = db.collection("platformAccounts").doc(uid);
  const accSnap = await accRef.get();
  if (!accSnap.exists) throw httpError(404, "ACCOUNT_NOT_FOUND");
  const acc = accSnap.data();
  const oldUsername = acc.username ? normalizeUsername(acc.username) : null;
  if (oldUsername === newUsername) return { username: newUsername, changed: false };

  const newAuthEmail = toAuthEmail(newUsername);
  const shouldUpdateAuthEmail = !acc.email || isInternalEmail(acc.email);

  const newRef = db.collection(USERNAMES_COLLECTION).doc(newUsername);
  const oldRef = oldUsername ? db.collection(USERNAMES_COLLECTION).doc(oldUsername) : null;

  await db.runTransaction(async (tx) => {
    const newSnap = await tx.get(newRef);
    if (newSnap.exists && newSnap.data()?.uid !== uid) throw httpError(409, "USERNAME_EXISTS");
    const ts = FieldValue.serverTimestamp();
    tx.set(newRef, { uid, updatedAt: ts });
    if (oldRef && oldUsername !== newUsername) tx.delete(oldRef);
    tx.update(accRef, {
      username: newUsername,
      ...(shouldUpdateAuthEmail ? { email: newAuthEmail } : {}),
      updatedAt: ts,
    });
  });

  if (shouldUpdateAuthEmail) {
    try {
      await auth.updateUser(uid, { email: newAuthEmail });
    } catch (err) {
      // Roll back Firestore username mapping on Auth error.
      await db.runTransaction(async (tx) => {
        tx.delete(newRef);
        if (oldRef) tx.set(oldRef, { uid });
        tx.update(accRef, { username: oldUsername || FieldValue.delete(), email: acc.email || FieldValue.delete() });
      }).catch(() => console.error("Rollback username failed"));
      if (err.code === "auth/email-already-exists") throw httpError(409, "USERNAME_EXISTS");
      throw httpError(500, "USERNAME_UPDATE_FAILED");
    }
  }

  return { username: newUsername, changed: true, authEmailUpdated: shouldUpdateAuthEmail };
}

async function createMemberInvite({ db, FieldValue, groupId, memberId, createdBy, webBaseUrl, now = () => Date.now() }) {
  const { data: memberData } = await getMemberInGroup(db, groupId, memberId);
  if (memberData.accountUid) throw httpError(409, "MEMBER_ALREADY_LINKED");

  const token = randomBytes(24).toString("base64url");
  const tokenHash = hashToken(token);
  const expiresAt = now() + INVITE_TTL_MS;

  await db.collection(INVITES_COLLECTION).doc(tokenHash).set({
    groupId,
    memberId,
    memberName: memberData.name || "",
    state: "pending",
    createdBy: createdBy || null,
    expiresAt,
    createdAt: FieldValue.serverTimestamp(),
  });

  const origin = webBaseUrl ? new URL(webBaseUrl).origin : "";
  return {
    token,
    invitePath: `/invite/${token}`,
    inviteUrl: origin ? `${origin}/invite/${token}` : `/invite/${token}`,
    expiresAt,
    suggestedUsername: suggestUsername(memberData.name),
  };
}

async function loadPendingInvite(db, token, now = () => Date.now()) {
  if (typeof token !== "string" || token.length < 16) throw httpError(400, "INVALID_INVITE");
  const ref = db.collection(INVITES_COLLECTION).doc(hashToken(token));
  const snap = await ref.get();
  if (!snap.exists) throw httpError(404, "INVITE_NOT_FOUND");
  const data = snap.data();
  if (data.state === "used") throw httpError(409, "INVITE_USED");
  if (data.state !== "pending") throw httpError(410, "INVITE_REVOKED");
  if (Number(data.expiresAt) < now()) throw httpError(410, "INVITE_EXPIRED");
  return { ref, data };
}

async function getInviteInfo({ db, token, now = () => Date.now() }) {
  const { data } = await loadPendingInvite(db, token, now);
  const [groupSnap, memberSnap] = await Promise.all([
    db.collection("groups").doc(data.groupId).get(),
    db.collection("members").doc(data.memberId).get(),
  ]);
  if (!groupSnap.exists || !memberSnap.exists) throw httpError(404, "INVITE_TARGET_MISSING");
  const memberData = memberSnap.data();
  if (memberData.accountUid) throw httpError(409, "MEMBER_ALREADY_LINKED");
  const groupData = groupSnap.data();
  return {
    groupId: data.groupId,
    groupName: groupData.name || data.groupId,
    groupKind: groupKindOf(groupData),
    memberId: data.memberId,
    memberName: memberData.name || data.memberName || "",
    suggestedUsername: suggestUsername(memberData.name || data.memberName),
    expiresAt: data.expiresAt,
  };
}

async function acceptInvite({
  db,
  auth,
  FieldValue,
  token,
  mode,
  username: rawUsername,
  password,
  displayName: rawDisplayName,
  callerUid,
  now = () => Date.now(),
}) {
  const { ref: inviteRef, data: invite } = await loadPendingInvite(db, token, now);
  const { ref: memberRef, data: memberData } = await getMemberInGroup(db, invite.groupId, invite.memberId);
  if (memberData.accountUid) throw httpError(409, "MEMBER_ALREADY_LINKED");

  if (mode === "link") {
    if (!callerUid) throw httpError(401, "UNAUTHENTICATED");
    const accSnap = await db.collection("platformAccounts").doc(callerUid).get();
    if (!accSnap.exists || accSnap.data().status !== "active") throw httpError(403, "PLATFORM_ACCESS_DENIED");
    if (await hasDuplicateAccountInGroup(db, invite.groupId, callerUid, invite.memberId)) {
      throw httpError(409, "ACCOUNT_ALREADY_LINKED_IN_GROUP");
    }
    await db.runTransaction(async (tx) => {
      const [iSnap, mSnap] = await Promise.all([tx.get(inviteRef), tx.get(memberRef)]);
      if (!iSnap.exists || iSnap.data().state !== "pending") throw httpError(409, "INVITE_USED");
      if (!mSnap.exists || mSnap.data().accountUid) throw httpError(409, "MEMBER_ALREADY_LINKED");
      const ts = FieldValue.serverTimestamp();
      tx.update(memberRef, {
        accountUid: callerUid,
        accountAvatarUrl: accSnap.data().avatarUrl || FieldValue.delete(),
        updatedAt: ts,
      });
      tx.update(inviteRef, { state: "used", usedByUid: callerUid, usedAt: ts });
    });
    return { ok: true, mode: "link", uid: callerUid, groupId: invite.groupId, memberId: invite.memberId };
  }

  if (mode !== "create") throw httpError(400, "INVALID_MODE");
  const username = normalizeUsername(rawUsername);
  if (!isValidUsername(username)) throw httpError(400, "INVALID_USERNAME");
  if (!isValidPassword(password)) throw httpError(400, "INVALID_PASSWORD");
  const displayName = isValidName(rawDisplayName) ? rawDisplayName.trim() : (memberData.name || username);

  const usernameRef = db.collection(USERNAMES_COLLECTION).doc(username);
  if ((await usernameRef.get()).exists) throw httpError(409, "USERNAME_EXISTS");

  const authEmail = toAuthEmail(username);
  let user;
  try {
    user = await auth.createUser({ email: authEmail, displayName, password });
  } catch (err) {
    if (err.code === "auth/email-already-exists") throw httpError(409, "USERNAME_EXISTS");
    throw httpError(500, "PROVISION_FAILED");
  }

  try {
    await db.runTransaction(async (tx) => {
      const [iSnap, mSnap, uSnap] = await Promise.all([tx.get(inviteRef), tx.get(memberRef), tx.get(usernameRef)]);
      if (!iSnap.exists || iSnap.data().state !== "pending") throw httpError(409, "INVITE_USED");
      if (!mSnap.exists || mSnap.data().accountUid) throw httpError(409, "MEMBER_ALREADY_LINKED");
      if (uSnap.exists) throw httpError(409, "USERNAME_EXISTS");

      const ts = FieldValue.serverTimestamp();
      tx.set(usernameRef, { uid: user.uid, createdAt: ts });
      tx.set(db.collection("platformAccounts").doc(user.uid), {
        username,
        email: authEmail,
        displayName,
        role: "member",
        status: "active",
        mustChangePassword: false,
        createdBy: invite.createdBy || user.uid,
        createdAt: ts,
        updatedAt: ts,
      });
      tx.update(memberRef, { accountUid: user.uid, updatedAt: ts });
      tx.update(inviteRef, { state: "used", usedByUid: user.uid, usedAt: ts });
    });
  } catch (err) {
    try { await auth.deleteUser(user.uid); } catch { console.error("Rollback invite deleteUser failed"); }
    if (err.status) throw err;
    throw httpError(500, "PROVISION_FAILED");
  }

  return {
    ok: true,
    mode: "create",
    uid: user.uid,
    username,
    groupId: invite.groupId,
    memberId: invite.memberId,
  };
}

async function createGroupJoinLink({ db, FieldValue, groupId, createdBy, webBaseUrl, now = () => Date.now() }) {
  const groupSnap = await db.collection("groups").doc(groupId).get();
  if (!groupSnap.exists) throw httpError(404, "GROUP_NOT_FOUND");

  // Revoke any previous active group join links for this group so only one stays valid.
  const prevSnap = await db.collection(INVITES_COLLECTION).where("groupId", "==", groupId).get();
  const batch = db.batch();
  prevSnap.docs.forEach((d) => {
    const data = d.data();
    if (data.type === "group" && data.state === "active") {
      batch.update(d.ref, { state: "revoked", revokedAt: FieldValue.serverTimestamp(), revokedBy: createdBy || null });
    }
  });

  const token = randomBytes(24).toString("base64url");
  const tokenHash = hashToken(token);
  const expiresAt = now() + INVITE_TTL_MS;
  batch.set(db.collection(INVITES_COLLECTION).doc(tokenHash), {
    type: "group",
    groupId,
    state: "active",
    useCount: 0,
    createdBy: createdBy || null,
    expiresAt,
    createdAt: FieldValue.serverTimestamp(),
  });
  await batch.commit();

  const origin = webBaseUrl ? new URL(webBaseUrl).origin : "";
  return {
    token,
    invitePath: `/join/${token}`,
    inviteUrl: origin ? `${origin}/join/${token}` : `/join/${token}`,
    expiresAt,
    useCount: 0,
  };
}

async function getGroupJoinLinkStatus({ db, groupId, now = () => Date.now() }) {
  const snap = await db.collection(INVITES_COLLECTION).where("groupId", "==", groupId).get();
  const active = snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((d) => d.type === "group" && d.state === "active" && Number(d.expiresAt) >= now())
    .sort((a, b) => Number(b.expiresAt || 0) - Number(a.expiresAt || 0))[0];
  if (!active) return { active: false, expiresAt: null, useCount: 0 };
  return {
    active: true,
    expiresAt: active.expiresAt,
    useCount: Number(active.useCount || 0),
  };
}

async function revokeGroupJoinLink({ db, FieldValue, groupId, revokedBy }) {
  const snap = await db.collection(INVITES_COLLECTION).where("groupId", "==", groupId).get();
  const batch = db.batch();
  let count = 0;
  snap.docs.forEach((d) => {
    const data = d.data();
    if (data.type === "group" && data.state === "active") {
      batch.update(d.ref, { state: "revoked", revokedAt: FieldValue.serverTimestamp(), revokedBy: revokedBy || null });
      count++;
    }
  });
  if (count > 0) await batch.commit();
  return { ok: true, revoked: count };
}

async function loadActiveGroupJoinLink(db, token, now = () => Date.now()) {
  if (typeof token !== "string" || token.length < 16) throw httpError(400, "INVALID_INVITE");
  const ref = db.collection(INVITES_COLLECTION).doc(hashToken(token));
  const snap = await ref.get();
  if (!snap.exists || snap.data().type !== "group") throw httpError(404, "INVITE_NOT_FOUND");
  const data = snap.data();
  if (data.state !== "active") throw httpError(410, "INVITE_REVOKED");
  if (Number(data.expiresAt) < now()) throw httpError(410, "INVITE_EXPIRED");
  return { ref, data };
}

async function getGroupJoinInfo({ db, token, now = () => Date.now() }) {
  const { data } = await loadActiveGroupJoinLink(db, token, now);
  const [groupSnap, membersSnap] = await Promise.all([
    db.collection("groups").doc(data.groupId).get(),
    db.collection("members").where("groupId", "==", data.groupId).get(),
  ]);
  if (!groupSnap.exists) throw httpError(404, "GROUP_NOT_FOUND");
  const groupData = groupSnap.data();
  const unlinkedMembers = membersSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((m) => !m.accountUid && !m.inactive && !m.isOpponent && m.name)
    .map((m) => ({
      id: m.id,
      name: String(m.name),
      nickname: m.nickname ? String(m.nickname) : "",
      suggestedUsername: suggestUsername(m.name),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "vi"));

  return {
    groupId: data.groupId,
    groupName: groupData.name || data.groupId,
    groupKind: groupKindOf(groupData),
    expiresAt: data.expiresAt,
    unlinkedMembers,
  };
}

async function acceptGroupJoin({
  db,
  auth,
  FieldValue,
  token,
  memberId,
  mode,
  username: rawUsername,
  password,
  displayName: rawDisplayName,
  callerUid,
  now = () => Date.now(),
}) {
  if (typeof memberId !== "string" || !memberId.trim()) throw httpError(400, "INVALID_MEMBER");
  const targetMemberId = memberId.trim();
  const { ref: inviteRef, data: invite } = await loadActiveGroupJoinLink(db, token, now);
  const { ref: memberRef, data: memberData } = await getMemberInGroup(db, invite.groupId, targetMemberId);
  if (memberData.accountUid) throw httpError(409, "MEMBER_ALREADY_LINKED");
  if (memberData.inactive || memberData.isOpponent) throw httpError(400, "INVALID_MEMBER");

  if (mode === "link") {
    if (!callerUid) throw httpError(401, "UNAUTHENTICATED");
    const accSnap = await db.collection("platformAccounts").doc(callerUid).get();
    if (!accSnap.exists || accSnap.data().status !== "active") throw httpError(403, "PLATFORM_ACCESS_DENIED");
    if (await hasDuplicateAccountInGroup(db, invite.groupId, callerUid, targetMemberId)) {
      throw httpError(409, "ACCOUNT_ALREADY_LINKED_IN_GROUP");
    }
    await db.runTransaction(async (tx) => {
      const [iSnap, mSnap] = await Promise.all([tx.get(inviteRef), tx.get(memberRef)]);
      if (!iSnap.exists || iSnap.data().state !== "active") throw httpError(410, "INVITE_REVOKED");
      if (Number(iSnap.data().expiresAt) < now()) throw httpError(410, "INVITE_EXPIRED");
      if (!mSnap.exists || mSnap.data().accountUid) throw httpError(409, "MEMBER_ALREADY_LINKED");
      const ts = FieldValue.serverTimestamp();
      tx.update(memberRef, {
        accountUid: callerUid,
        accountAvatarUrl: accSnap.data().avatarUrl || FieldValue.delete(),
        updatedAt: ts,
      });
      tx.update(inviteRef, { useCount: FieldValue.increment(1), updatedAt: ts });
    });
    return { ok: true, mode: "link", uid: callerUid, groupId: invite.groupId, memberId: targetMemberId };
  }

  if (mode !== "create") throw httpError(400, "INVALID_MODE");
  const username = normalizeUsername(rawUsername);
  if (!isValidUsername(username)) throw httpError(400, "INVALID_USERNAME");
  if (!isValidPassword(password)) throw httpError(400, "INVALID_PASSWORD");
  const displayName = isValidName(rawDisplayName) ? rawDisplayName.trim() : (memberData.name || username);

  const usernameRef = db.collection(USERNAMES_COLLECTION).doc(username);
  if ((await usernameRef.get()).exists) throw httpError(409, "USERNAME_EXISTS");

  const authEmail = toAuthEmail(username);
  let user;
  try {
    user = await auth.createUser({ email: authEmail, displayName, password });
  } catch (err) {
    if (err.code === "auth/email-already-exists") throw httpError(409, "USERNAME_EXISTS");
    throw httpError(500, "PROVISION_FAILED");
  }

  try {
    await db.runTransaction(async (tx) => {
      const [iSnap, mSnap, uSnap] = await Promise.all([tx.get(inviteRef), tx.get(memberRef), tx.get(usernameRef)]);
      if (!iSnap.exists || iSnap.data().state !== "active") throw httpError(410, "INVITE_REVOKED");
      if (Number(iSnap.data().expiresAt) < now()) throw httpError(410, "INVITE_EXPIRED");
      if (!mSnap.exists || mSnap.data().accountUid) throw httpError(409, "MEMBER_ALREADY_LINKED");
      if (uSnap.exists) throw httpError(409, "USERNAME_EXISTS");

      const ts = FieldValue.serverTimestamp();
      tx.set(usernameRef, { uid: user.uid, createdAt: ts });
      tx.set(db.collection("platformAccounts").doc(user.uid), {
        username,
        email: authEmail,
        displayName,
        role: "member",
        status: "active",
        mustChangePassword: false,
        createdBy: invite.createdBy || user.uid,
        createdAt: ts,
        updatedAt: ts,
      });
      tx.update(memberRef, { accountUid: user.uid, updatedAt: ts });
      tx.update(inviteRef, { useCount: FieldValue.increment(1), updatedAt: ts });
    });
  } catch (err) {
    try { await auth.deleteUser(user.uid); } catch { console.error("Rollback group join deleteUser failed"); }
    if (err.status) throw err;
    throw httpError(500, "PROVISION_FAILED");
  }

  return {
    ok: true,
    mode: "create",
    uid: user.uid,
    username,
    groupId: invite.groupId,
    memberId: targetMemberId,
  };
}

module.exports = {
  INTERNAL_EMAIL_DOMAIN,
  INVITES_COLLECTION,
  USERNAMES_COLLECTION,
  INVITE_TTL_MS,
  httpError,
  hashToken,
  normalizeUsername,
  isValidUsername,
  isValidPassword,
  isValidName,
  isInternalEmail,
  toAuthEmail,
  generateTempPassword,
  suggestUsername,
  hasDuplicateAccountInGroup,
  getMemberInGroup,
  deriveMemberAccountStatus,
  sanitizeAccountForClient,
  createMemberAccountForMember,
  linkExistingAccountToMember,
  unlinkAccountFromMember,
  resetMemberAccountPassword,
  changeAccountUsername,
  createMemberInvite,
  getInviteInfo,
  acceptInvite,
  createGroupJoinLink,
  getGroupJoinLinkStatus,
  revokeGroupJoinLink,
  getGroupJoinInfo,
  acceptGroupJoin,
};
