// js/account.js
// Self-service data export (JSON download) and permanent account deletion.
import {
    collection, query, where, getDocs, doc, getDoc, deleteDoc
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import { getStorage, ref, deleteObject } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-storage.js";
import { deleteUser } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";
import { db, auth } from "./script.js";

function plain(value) {
    // Convert Firestore Timestamps to ISO strings for the export file.
    return JSON.parse(JSON.stringify(value, (k, v) =>
        v && typeof v === 'object' && typeof v.seconds === 'number' && typeof v.nanoseconds === 'number'
            ? new Date(v.seconds * 1000).toISOString() : v));
}

async function collectMyData(uid) {
    const data = { exportedAt: new Date().toISOString(), uid, email: auth.currentUser.email };
    const userSnap = await getDoc(doc(db, "users", uid));
    data.profile = userSnap.exists() ? plain(userSnap.data()) : null;

    const files = await getDocs(query(collection(db, "files"), where("owner", "==", uid)));
    data.files = files.docs.map(d => ({ id: d.id, ...plain(d.data()) }));

    const chats = await getDocs(query(collection(db, "ai_chats"), where("participants", "array-contains", uid)));
    data.aiChats = [];
    for (const c of chats.docs) {
        const msgs = await getDocs(collection(db, "ai_chats", c.id, "messages"));
        data.aiChats.push({ id: c.id, ...plain(c.data()), messages: msgs.docs.map(m => ({ id: m.id, ...plain(m.data()) })) });
    }

    const payments = await getDocs(query(collection(db, "payments"), where("uid", "==", uid)));
    data.payments = payments.docs.map(d => ({ id: d.id, ...plain(d.data()) }));
    return { data, files, chats };
}

export async function exportMyData() {
    const user = auth.currentUser;
    if (!user) return alert("Please sign in first.");
    try {
        const { data } = await collectMyData(user.uid);
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `flowtide-data-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (err) {
        alert("Export failed: " + err.message);
    }
}

export async function deleteMyAccount() {
    const user = auth.currentUser;
    if (!user) return alert("Please sign in first.");
    const typed = prompt('This permanently deletes your account, files and AI chats. Type DELETE to confirm.');
    if (typed !== 'DELETE') return;

    try {
        // Firebase only deletes accounts that signed in recently (about 5 minutes).
        // Check this first so no data is removed if deleteUser would be refused.
        const token = await user.getIdTokenResult();
        const authAgeMs = Date.now() - new Date(token.authTime).getTime();
        if (!(authAgeMs < 4 * 60 * 1000)) {
            alert("For your security, please log out, log in again and then repeat the deletion within a few minutes.");
            return;
        }

        const { files, chats } = await collectMyData(user.uid);
        const storage = getStorage();
        for (const f of files.docs) {
            const path = f.data().storagePath;
            if (path) { try { await deleteObject(ref(storage, path)); } catch (e) { /* already gone */ } }
            await deleteDoc(f.ref);
        }
        for (const c of chats.docs) {
            const participants = c.data().participants || [];
            if (participants.length === 1 && participants[0] === user.uid) {
                const msgs = await getDocs(collection(db, "ai_chats", c.id, "messages"));
                for (const m of msgs.docs) await deleteDoc(m.ref);
                await deleteDoc(c.ref);
            }
        }
        await deleteDoc(doc(db, "users", user.uid));
        await deleteUser(user);
        alert("Your account has been deleted.");
        window.location.href = "/home";
    } catch (err) {
        if (err && err.code === 'auth/requires-recent-login') {
            alert("For your security, please log out, log in again and then repeat the deletion.");
        } else {
            alert("Deletion failed: " + err.message);
        }
    }
}

export function initAccountPage() {
    const exportBtn = document.getElementById('export-data-btn');
    const deleteBtn = document.getElementById('delete-account-btn');
    if (exportBtn) exportBtn.onclick = exportMyData;
    if (deleteBtn) deleteBtn.onclick = deleteMyAccount;
}
