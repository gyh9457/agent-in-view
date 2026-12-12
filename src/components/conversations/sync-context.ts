"use client";

import { createContext } from "react";

export const ConversationConflictContext = createContext<(() => void) | null>(null);
export const ConversationDeletedContext = createContext<((id: string) => void) | null>(null);
