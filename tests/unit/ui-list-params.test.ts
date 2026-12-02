import { describe, expect, it } from "vitest";

import {
  clearListSearchParams,
  parseListParams,
  toListQuery,
  updateListSearchParams,
  type ListParamsConfig,
} from "@/lib/http/list-query";

const config: ListParamsConfig<"status" | "categoryId"> = {
  filterKeys: ["status", "categoryId"],
  defaultSort: "created_desc",
};

const params = (query: string) => new URLSearchParams(query);

describe("parseListParams", () => {
  it("uses defaults for an empty URL", () => {
    expect(parseListParams(params(""), config)).toEqual({
      page: 1,
      pageSize: 20,
      sort: "created_desc",
      search: "",
      filters: {},
    });
  });

  it("reads page, page size, sort, search and configured filters only", () => {
    const parsed = parseListParams(
      params("page=3&pageSize=50&sort=price_asc&search=%20silk%20&status=ACTIVE&categoryId=c1&other=x"),
      config,
    );
    expect(parsed).toEqual({
      page: 3,
      pageSize: 50,
      sort: "price_asc",
      search: "silk",
      filters: { status: "ACTIVE", categoryId: "c1" },
    });
  });

  it("ignores invalid values", () => {
    const parsed = parseListParams(params("page=0&pageSize=7&sort=%3Cscript%3E&status="), config);
    expect(parsed.page).toBe(1);
    expect(parsed.pageSize).toBe(20);
    expect(parsed.sort).toBe("created_desc");
    expect(parsed.filters).toEqual({});
    expect(parseListParams(params("page=-2&pageSize=1000"), config)).toMatchObject({ page: 1, pageSize: 20 });
    expect(parseListParams(params("page=abc"), config).page).toBe(1);
  });

  it("caps search text length", () => {
    expect(parseListParams(params(`search=${"a".repeat(300)}`), config).search).toHaveLength(100);
  });

  it("honours custom page sizes", () => {
    const custom = { defaultPageSize: 50, pageSizeOptions: [25, 50] } satisfies ListParamsConfig;
    expect(parseListParams(params(""), custom).pageSize).toBe(50);
    expect(parseListParams(params("pageSize=25"), custom).pageSize).toBe(25);
    expect(parseListParams(params("pageSize=20"), custom).pageSize).toBe(50);
  });
});

describe("updateListSearchParams", () => {
  it("changes the page without touching other params", () => {
    const next = updateListSearchParams(params("status=ACTIVE&tab=x"), { page: 4 }, config);
    expect(next.toString()).toBe("status=ACTIVE&tab=x&page=4");
    expect(updateListSearchParams(params("page=4"), { page: 1 }, config).toString()).toBe("");
  });

  it("resets to page 1 when search, sort, filters or page size change", () => {
    expect(updateListSearchParams(params("page=3"), { search: "silk" }, config).toString()).toBe("search=silk");
    expect(updateListSearchParams(params("page=3"), { sort: "price_asc" }, config).toString()).toBe("sort=price_asc");
    expect(updateListSearchParams(params("page=3"), { filters: { status: "DRAFT" } }, config).toString()).toBe(
      "status=DRAFT",
    );
    expect(updateListSearchParams(params("page=3"), { pageSize: 50 }, config).toString()).toBe("pageSize=50");
  });

  it("keeps the page when nothing actually changed", () => {
    expect(updateListSearchParams(params("page=3&search=silk"), { search: " silk " }, config).toString()).toBe(
      "page=3&search=silk",
    );
  });

  it("omits defaults and removes cleared values", () => {
    expect(updateListSearchParams(params("sort=price_asc"), { sort: "created_desc" }, config).toString()).toBe("");
    expect(updateListSearchParams(params("sort=price_asc"), { sort: null }, config).toString()).toBe("");
    expect(updateListSearchParams(params("pageSize=50"), { pageSize: 20 }, config).toString()).toBe("");
    expect(
      updateListSearchParams(
        params("search=silk&status=ACTIVE"),
        { search: "", filters: { status: undefined } },
        config,
      ).toString(),
    ).toBe("");
  });

  it("applies page together with other changes", () => {
    expect(updateListSearchParams(params(""), { search: "x", page: 2 }, config).toString()).toBe("search=x&page=2");
  });
});

describe("clearListSearchParams / toListQuery", () => {
  it("clears list state but keeps unrelated params", () => {
    const next = clearListSearchParams(
      params("page=2&pageSize=50&sort=a&search=b&status=c&categoryId=d&tab=items"),
      config,
    );
    expect(next.toString()).toBe("tab=items");
  });

  it("builds the API query without empty values", () => {
    expect(toListQuery(parseListParams(params("search=silk&status=ACTIVE"), config))).toEqual({
      page: 1,
      pageSize: 20,
      sort: "created_desc",
      search: "silk",
      status: "ACTIVE",
    });
    expect(toListQuery(parseListParams(params(""), {}))).toEqual({ page: 1, pageSize: 20 });
  });
});
