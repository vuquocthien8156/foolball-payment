import { useEffect, useState } from "react";
import { collection, getDocs, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useAuth } from "@/contexts/AuthContext";

/**
 * Resolves the signed-in user's linked member document ID inside a group.
 * Keeps existing public pages untouched while replacing localStorage identity.
 */
export function useGroupLinkedMember(groupId: string) {
  const { user } = useAuth();
  const key = user && groupId ? `${groupId}:${user.uid}` : "";
  const [state, setState] = useState<{ key: string; memberId: string | null; memberName: string | null; loading: boolean }>({
    key: "",
    memberId: null,
    memberName: null,
    loading: false,
  });

  useEffect(() => {
    if (!user || !groupId) {
      setState({ key: "", memberId: null, memberName: null, loading: false });
      return;
    }
    let cancelled = false;
    setState({ key, memberId: null, memberName: null, loading: true });
    const q = query(collection(db, "members"), where("accountUid", "==", user.uid));
    getDocs(q)
      .then((snap) => {
        if (cancelled) return;
        const match = snap.docs.find((d) => (d.data().groupId || "football-zigvy") === groupId);
        setState({
          key,
          memberId: match ? match.id : null,
          memberName: match ? String(match.data().name || "") : null,
          loading: false,
        });
      })
      .catch(() => {
        if (!cancelled) setState({ key, memberId: null, memberName: null, loading: false });
      });
    return () => { cancelled = true; };
  }, [user, groupId, key]);

  if (!user || !groupId) return { memberId: null, memberName: null, loading: false };
  return state.key === key
    ? { memberId: state.memberId, memberName: state.memberName, loading: state.loading }
    : { memberId: null, memberName: null, loading: true };
}
