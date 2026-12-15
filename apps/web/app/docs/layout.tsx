import type { ReactNode } from "react";
import Image from "next/image";
import { DocsLayout } from "fumadocs-ui/layouts/docs";
import { RootProvider } from "fumadocs-ui/provider/next";
import { docsSource } from "@/lib/docs-source";
import "fumadocs-ui/style.css";
import "./podway-docs.css";
import DocsDarkClass from "./docs-dark-class";

function DocsWordmark() {
  return (
    <span className="podway-docs-wordmark">
      <Image src="/podway-mark.svg" alt="" width={24} height={24} aria-hidden />
      <span>
        <strong>podway</strong>
        <small>docs</small>
      </span>
    </span>
  );
}

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <RootProvider
      // The root layout's ThemeProvider owns the theme (next-themes ignores a nested provider);
      // the docs follow it — see podway-docs.css.
      theme={{ enabled: false }}
      search={{ options: { defaultTag: undefined } }}
    >
      <DocsDarkClass />
      <DocsLayout
        tree={docsSource.pageTree}
        nav={{ title: <DocsWordmark />, url: "/docs" }}
        themeSwitch={{ enabled: false }}
        githubUrl="https://github.com/Podway-Cloud/podway"
        links={[
          { text: "Product", url: "/", active: "none" },
          { text: "Dashboard", url: "/dashboard", type: "button" },
        ]}
        sidebar={{ defaultOpenLevel: 1 }}
      >
        {children}
      </DocsLayout>
    </RootProvider>
  );
}
