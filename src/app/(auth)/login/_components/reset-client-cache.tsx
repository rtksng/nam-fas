"use client";

import { useQueryClient } from "@tanstack/react-query";
import * as React from "react";

/**
 * Drops all cached admin data when the login page is shown (after signing out or when a session
 * expired), so nothing from the previous session is reused in this browser tab.
 */
export function ResetClientCache() {
  const queryClient = useQueryClient();
  React.useEffect(() => {
    queryClient.clear();
  }, [queryClient]);
  return null;
}
