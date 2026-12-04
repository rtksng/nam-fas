"use client";

import { ChevronDown, KeyRound, LogOut } from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ROUTES } from "@/config/constants";

export interface UserMenuProps {
  name: string;
  email: string;
  /** Server action that signs out (see `src/app/(admin)/admin/actions.ts`). */
  signOutAction: (formData: FormData) => void | Promise<void>;
}

function initialsOf(value: string): string {
  const words = value.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? `${words[0]?.[0] ?? ""}${words[words.length - 1]?.[0] ?? ""}` : value.slice(0, 2);
  return letters.toUpperCase() || "A";
}

/** Header account menu: who is signed in, change password, sign out. */
export function UserMenu({ name, email, signOutAction }: UserMenuProps) {
  const signOutForm = React.useRef<HTMLFormElement>(null);
  const displayName = name.trim() || email;

  return (
    <>
      {/* Lives outside the menu so the submission survives the menu closing. */}
      <form ref={signOutForm} action={signOutAction} hidden />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" className="h-auto min-h-9 gap-2 rounded-full py-1 pr-2 pl-1 whitespace-normal">
            <Avatar size="sm" className="after:hidden">
              <AvatarFallback className="bg-primary/10 text-[0.7rem] font-semibold text-primary">
                {initialsOf(displayName)}
              </AvatarFallback>
            </Avatar>
            <span className="hidden max-w-40 text-left text-sm leading-tight font-medium break-words sm:inline">
              {displayName}
            </span>
            <ChevronDown className="text-muted-foreground" />
            <span className="sr-only">Account menu</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel className="flex flex-col gap-0.5 px-2 py-1.5">
            <span className="text-sm font-medium break-words text-foreground">{displayName}</span>
            <span className="text-xs font-normal wrap-anywhere text-muted-foreground">{email}</span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <Link href={`${ROUTES.settings}#security`}>
              <KeyRound />
              Change password
            </Link>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => signOutForm.current?.requestSubmit()}>
            <LogOut />
            Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
