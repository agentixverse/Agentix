import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { SidebarProvider } from "@/components/atoms/sidebar";
import { ThemeProvider } from "./theme";

// Create a client
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5, // 5 minutes
      retry: 1,
    },
  },
});

/*
  The session bootstrap (`useSessionBootstrap`, `/auth/me`) is cut with
  accounts (decision 37): 9.1b P2. The token is held at boot from the URL
  fragment (client.tsx); there is no server-side session to validate.
*/
const SessionBootstrap = ({ children }: { children: React.ReactNode }) => {
  return <>{children}</>;
};

const RootProvider = ({ children }: { children: React.ReactNode }) => {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider
        attribute={["class", "data-theme"]}
        defaultTheme="system"
        enableSystem
        disableTransitionOnChange
      >
        <SidebarProvider>
          <SessionBootstrap>{children}</SessionBootstrap>
        </SidebarProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
};

export default RootProvider;
