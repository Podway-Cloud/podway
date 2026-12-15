import { loader } from "fumadocs-core/source";
import { toFumadocsSource } from "fumadocs-mdx/runtime/server";
import { docs, meta } from "@/.source/server";

export const docsSource = loader(toFumadocsSource(docs, meta), { baseUrl: "/docs" });
