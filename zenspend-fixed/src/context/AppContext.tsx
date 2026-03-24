import React, { createContext, useContext, useState, useEffect } from 'react';
import { AppState, Transaction, Bill, Goal } from '../types';
import { getFinancialAdvice } from '../services/groqService';

const API = 'https://zenspend-backend-1.onrender.com';

const api = {
  get:    (path: string)            => fetch(`${API}${path}`).then(r => r.json()),
  post:   (path: string, body: any) => fetch(`${API}${path}`, { method: 'POST',  headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) }).then(r => r.json()),
  patch:  (path: string, body: any) => fetch(`${API}${path}`, { method: 'PATCH', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) }).then(r => r.json()),
  delete: (path: string)            => fetch(`${API}${path}`, { method: 'DELETE' }).then(r => r.json()),
};

interface AppContextType extends AppState {
  userId: string | null;
  user: { displayName?: string; isAnonymous?: boolean } | null;
  loading: boolean;
  isFirebaseActive: boolean;
  login: (email: string, displayName: string) => Promise<void>;
  logout: () => void;
  setBudget: (amount: number) => void;
  setSavingAllowance: (amount: number) => void;
  setExamMode: (active: boolean) => void;
  completeOnboarding: () => void;
  addTransaction: (t: Transaction) => void;
  addGoal: (goal: Omit<Goal, 'id' | 'currentAmount'>) => void;
  deleteGoal: (id: string) => void;
  smartAdjustBudget: () => Promise<{ message: string; adjusted: boolean }>;
  toggleLegibility: () => void;
  loginWithGoogle: () => Promise<void>;
  getGroqAdvice: (prompt: string) => Promise<string>;
}

const INITIAL_STATE: AppState = {
  currentBudget: 2500, savingAllowance: 345, personalityScore: 0,
  personalityType: 'Unknown', isExamModeActive: false, hasCompletedOnboarding: false,
  transactions: [], bills: [], goals: [], streakCount: 0, highLegibility: false,
};

const AppContext = createContext<AppContextType | undefined>(undefined);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [userId, setUserId]   = useState<string | null>(() => localStorage.getItem('zs_user_id'));
  const [loading, setLoading] = useState(true);
  const [state, setState]     = useState<AppState>(INITIAL_STATE);

  useEffect(() => {
    if (!userId) { setLoading(false); return; }
    const load = async () => {
      setLoading(true);
      try {
        const [user, transactions, bills, goals] = await Promise.all([
          api.get(`/users/${userId}`),
          api.get(`/users/${userId}/transactions?limit=50`),
          api.get(`/users/${userId}/bills`),
          api.get(`/users/${userId}/goals`),
        ]);
        setState({
          currentBudget: user.current_budget, savingAllowance: user.saving_allowance,
          personalityScore: user.personality_score, personalityType: user.personality_type,
          isExamModeActive: !!user.exam_mode_active, hasCompletedOnboarding: !!user.onboarding_done,
          streakCount: user.streak_count, highLegibility: !!user.high_legibility,
          transactions: transactions.map((t: any) => ({ id: t.transaction_id, title: t.title, amount: t.amount, category: t.category, date: t.txn_date })),
          bills: bills.map((b: any) => ({ id: b.bill_id, title: b.title, amount: b.amount, dueDate: b.due_date })),
          goals: goals.map((g: any) => ({ id: g.goal_id, title: g.title, targetAmount: g.target_amount, currentAmount: g.current_amount, deadline: g.deadline })),
        });
      } catch (e) {
        console.error('Failed to load user data', e);
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [userId]);

  const login = async (email: string, displayName: string) => {
    try {
      const users: any[] = await api.get('/users');
      const existing = users.find((u: any) => u.email === email);
      const id = existing ? existing.user_id : (await api.post('/users', { email, display_name: displayName })).user_id;
      localStorage.setItem('zs_user_id', id);
      setUserId(id);
    } catch (e) {
      console.error('Login failed', e);
      throw e;
    }
  };

  const logout = () => { localStorage.removeItem('zs_user_id'); setUserId(null); setState(INITIAL_STATE); };
  const loginWithGoogle = async () => {};

  const patchUser = async (fields: Record<string, any>) => {
    if (!userId) return;
    await api.patch(`/users/${userId}`, fields);
    const keyMap: Record<string, string> = {
      current_budget: 'currentBudget', saving_allowance: 'savingAllowance',
      personality_score: 'personalityScore', personality_type: 'personalityType',
      streak_count: 'streakCount', high_legibility: 'highLegibility',
      exam_mode_active: 'isExamModeActive', onboarding_done: 'hasCompletedOnboarding',
    };
    setState(prev => ({ ...prev, ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [keyMap[k] ?? k, v])) }));
  };

  const setBudget          = (n: number)  => patchUser({ current_budget: n });
  const setSavingAllowance = (n: number)  => patchUser({ saving_allowance: n });
  const setExamMode        = (b: boolean) => patchUser({ exam_mode_active: b });
  const toggleLegibility   = ()           => patchUser({ high_legibility: !state.highLegibility });
  const completeOnboarding = ()           => patchUser({ onboarding_done: true });

  const addTransaction = async (t: Transaction) => {
    if (!userId) return;
    const created = await api.post(`/users/${userId}/transactions`, { title: t.title, amount: t.amount, category: t.category, txn_date: t.date });
    setState(prev => ({ ...prev, transactions: [{ ...t, id: created.transaction_id }, ...prev.transactions] }));
  };

  const addGoal = async (goalData: Omit<Goal, 'id' | 'currentAmount'>) => {
    if (!userId) return;
    const created = await api.post(`/users/${userId}/goals`, { title: goalData.title, target_amount: goalData.targetAmount, deadline: goalData.deadline });
    setState(prev => ({ ...prev, goals: [...prev.goals, { id: created.goal_id, currentAmount: 0, ...goalData }] }));
  };

  const deleteGoal = async (id: string) => {
    if (!userId) return;
    await api.delete(`/users/${userId}/goals/${id}`);
    setState(prev => ({ ...prev, goals: prev.goals.filter(g => g.id !== id) }));
  };

  const smartAdjustBudget = async () => {
    const gap = state.goals.reduce((a, g) => a + g.targetAmount, 0) - state.savingAllowance;
    if (gap <= 0) return { message: "You've reached all your goals! Awesome job.", adjusted: false };
    const recentWants = state.transactions.filter(t => t.category === 'Wants').slice(0, 5).reduce((a, t) => a + t.amount, 0);
    if (recentWants > 50) {
      const adj = Math.min(state.currentBudget * 0.1, recentWants * 0.5);
      await patchUser({ current_budget: state.currentBudget - adj, saving_allowance: state.savingAllowance + adj });
      const advice = await getFinancialAdvice(`Moved $${adj.toFixed(2)} to savings. Wants: $${recentWants.toFixed(2)}. Goals: ${state.goals.map(g => g.title).join(', ')}. Punchy Gen Z encouragement.`);
      return { message: advice, adjusted: true };
    }
    return { message: "Your spending looks great! You're on track for your goals.", adjusted: false };
  };

  const getGroqAdvice = (prompt: string) => getFinancialAdvice(prompt);

  return (
    <AppContext.Provider value={{ ...state, userId, user: null, loading, isFirebaseActive: false, login, logout, loginWithGoogle, setBudget, setSavingAllowance, setExamMode, completeOnboarding, addTransaction, addGoal, deleteGoal, smartAdjustBudget, toggleLegibility, getGroqAdvice }}>
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) throw new Error('useApp must be used within AppProvider');
  return context;
};
