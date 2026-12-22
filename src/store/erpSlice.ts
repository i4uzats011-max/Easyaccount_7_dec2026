import { createSlice, type PayloadAction } from "@reduxjs/toolkit";

export type SaveEntityKind =
  | "PARTY"
  | "ITEM"
  | "LEDGER"
  | "COMPANY"
  | "VOUCHER"
  | "GENERAL";

export interface SaveTransitionBanner {
  id: string;
  kind: SaveEntityKind;
  title: string;
  subtitle: string;
  details?: string[];
  nextStepLabel?: string;
  nextStepTarget?:
    | "CLOSE_ONLY"
    | "GOTO_ITEM_ALLOC"
    | "GOTO_PARTY_VERIFY"
    | "GOTO_INVOICE_ROWS"
    | "GOTO_VOUCHER_NEXT";
  timestamp: number;
}

export interface ErpUiState {
  saveToast: SaveTransitionBanner | null;
  lastSavedPartyId: string | null;
  lastSavedItemId: string | null;
  lastSavedVoucherId: string | null;
  nextWindowPrompt: SaveTransitionBanner | null;
  transitionSeq: number;
}

const initialState: ErpUiState = {
  saveToast: null,
  lastSavedPartyId: null,
  lastSavedItemId: null,
  lastSavedVoucherId: null,
  nextWindowPrompt: null,
  transitionSeq: 0,
};

const erpSlice = createSlice({
  name: "erp",
  initialState,
  reducers: {
    notifySaveSuccess(
      state,
      action: PayloadAction<Omit<SaveTransitionBanner, "id" | "timestamp"> & { showModal?: boolean }>
    ) {
      const entry: SaveTransitionBanner = {
        ...action.payload,
        id: `save_${Date.now()}_${state.transitionSeq + 1}`,
        timestamp: Date.now(),
      };
      state.transitionSeq += 1;
      state.saveToast = entry;
      if (action.payload.showModal) {
        state.nextWindowPrompt = entry;
      }
    },
    dismissSaveToast(state) {
      state.saveToast = null;
    },
    dismissNextWindowPrompt(state) {
      state.nextWindowPrompt = null;
    },
    setRecentSavedIds(
      state,
      action: PayloadAction<{
        partyId?: string | null;
        itemId?: string | null;
        voucherId?: string | null;
      }>
    ) {
      if (action.payload.partyId !== undefined) state.lastSavedPartyId = action.payload.partyId;
      if (action.payload.itemId !== undefined) state.lastSavedItemId = action.payload.itemId;
      if (action.payload.voucherId !== undefined) state.lastSavedVoucherId = action.payload.voucherId;
    },
  },
});

export const {
  notifySaveSuccess,
  dismissSaveToast,
  dismissNextWindowPrompt,
  setRecentSavedIds,
} = erpSlice.actions;

export const erpReducer = erpSlice.reducer;
