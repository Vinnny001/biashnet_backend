import { forbidden } from "../utils/errors.js";

/*
=========================================================
REQUIRE EMPLOYEE ROLE
=========================================================

Factory middleware, must run after employeeAuth. Mirrors
payment/biashnet-mpesa-api's middleware/requireEmployeeRole.js.
There is no catch-all work role: Admin is its own account, signed
into separately, so an old roles.admin flag on an employee record
grants nothing here.
=========================================================
*/

export function requireEmployeeRole(...allowedRoles) {
  return (req, res, next) => {
    const roles = req.employee?.roles || {};
    const hasAllowedRole = allowedRoles.some((role) => roles[role] === true);

    if (!hasAllowedRole) {
      next(forbidden(`This action requires one of the following roles: ${allowedRoles.join(", ")}.`));
      return;
    }

    next();
  };
}
