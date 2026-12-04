import { apiHandler } from "@/lib/api/handler";
import { NotFoundError } from "@/lib/errors";

/**
 * Any other /api address: the API's own JSON "not found" with a request id, whatever the method, instead
 * of a web page. Real routes always take precedence over this catch-all.
 */
const missing = apiHandler({ auth: "public" }, async () => {
  throw new NotFoundError("Endpoint");
});

export { missing as DELETE, missing as GET, missing as PATCH, missing as POST, missing as PUT };
