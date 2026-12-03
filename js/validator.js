/* ==========================
   SQL VALIDATOR
   ========================== */

window.Validator = {

    /* ==========================
       HELPERS
       ========================== */

    stripSqlComments(sql){
        return String(sql || "")
            .replace(/--[^\n\r]*/g, "")
            .replace(/\/\*[\s\S]*?\*\//g, "")
            .trim();
    },

    hasTopLevelOrderBy(sql){
        let s = this.stripSqlComments(sql)
            .replace(/'(?:''|[^'])*'/g, "''")
            .replace(/"(?:""|[^"])*"/g, '""');
        let prev;
        do {
            prev = s;
            s = s.replace(/\([^()]*\)/g, "");
        } while (s !== prev);
        return /\bORDER\s+BY\b/i.test(s);
    },

    isOrderSensitive(exercise){
        if(exercise.orderSensitive !== undefined){
            return Boolean(exercise.orderSensitive);
        }
        const type = exercise.validationType || "select";
        if(type !== "select") return false;
        return this.hasTopLevelOrderBy(exercise.expectedQuery);
    },

    /* ==========================
       MAIN VALIDATION
       ========================== */

    async validate(exercise, userSQL){
        try{
            const cleaned = this.stripSqlComments(userSQL);
            if(!cleaned){
                return {
                    success: false,
                    message: "Please enter a SQL query before running."
                };
            }

            const type = exercise.validationType || "select";

            if(type === "conceptual"){
                return this.validateConceptual(exercise, cleaned);
            }

            if(type === "dml"){
                return this.validateDML(exercise, userSQL);
            }

            if(type === "ddl"){
                return this.validateDDL(exercise, userSQL);
            }

            if(type === "multi"){
                return this.validateMulti(exercise, userSQL);
            }

            /* Default: SELECT comparison */
            return this.validateSelect(exercise, userSQL);
        } catch(error){
            return {
                success: false,
                message: error.message
            };
        }
    },

    /* ==========================
       CONCEPTUAL (POSTGRESQL/MYSQL)
       ========================== */

    validateConceptual(exercise, cleanedSQL){
        const rules = exercise.conceptualPatterns || [];
        for(const rule of rules){
            const regex = rule.regex instanceof RegExp ? rule.regex : new RegExp(rule.regex, "i");
            if(!regex.test(cleanedSQL)){
                return {
                    success: false,
                    message: rule.message || "Your SQL statement is missing a required PostgreSQL/MySQL clause."
                };
            }
        }

        const refText = exercise.referenceSQL
            ? ` Reference syntax: ${exercise.referenceSQL}`
            : "";

        return {
            success: true,
            message: `Valid PostgreSQL/MySQL syntax!${refText}`
        };
    },

    /* ==========================
       SELECT VALIDATION
       ========================== */

    validateSelect(exercise, userSQL){
        Database.reset();
        if(exercise.setupSQL){
            Database.execute(exercise.setupSQL);
        }

        const expected = Database.execute(exercise.expectedQuery);

        Database.reset();
        if(exercise.setupSQL){
            Database.execute(exercise.setupSQL);
        }

        const actual = Database.execute(userSQL);

        if(!actual.success){
            return {
                success: false,
                message: actual.error
            };
        }

        if(!expected.success){
            return {
                success: false,
                message: "Exercise definition error."
            };
        }

        const orderSensitive = this.isOrderSensitive(exercise);

        const comparison = this.compareResults(expected.data, actual.data, {
            strictColumns: Boolean(exercise.strictColumns),
            orderSensitive
        });

        if(comparison.match && orderSensitive && !this.hasTopLevelOrderBy(userSQL)){
            return {
                success: false,
                message: "Your rows match by coincidence, but your query is missing an ORDER BY clause to guarantee the required sort order."
            };
        }

        return {
            success: comparison.match,
            message: comparison.match
                ? "Query result matches expected output."
                : comparison.reason
        };
    },

    /* ==========================
       DML VALIDATION
       ========================== */

    validateDML(exercise, userSQL){
        Database.reset();
        if(exercise.setupSQL){
            Database.execute(exercise.setupSQL);
        }

        const expExec = Database.execute(exercise.expectedQuery);
        if(!expExec.success){
            return {
                success: false,
                message: "Exercise definition error."
            };
        }

        const expected = Database.execute(exercise.verificationQuery);

        Database.reset();
        if(exercise.setupSQL){
            Database.execute(exercise.setupSQL);
        }

        const userExec = Database.execute(userSQL);
        if(!userExec.success){
            return {
                success: false,
                message: userExec.error
            };
        }

        const actual = Database.execute(exercise.verificationQuery);

        if(!expected.success || !actual.success){
            return {
                success: false,
                message: "Could not verify database state."
            };
        }

        const comparison = this.compareResults(expected.data, actual.data, {
            strictColumns: false,
            orderSensitive: this.hasTopLevelOrderBy(exercise.verificationQuery)
        });

        return {
            success: comparison.match,
            message: comparison.match
                ? "Database state matches expected result."
                : `Database state does not match. ${comparison.reason}`
        };
    },

    /* ==========================
       DDL VALIDATION
       ========================== */

    validateDDL(exercise, userSQL){
        Database.reset();
        if(exercise.setupSQL){
            Database.execute(exercise.setupSQL);
        }

        const userExec = Database.execute(userSQL);
        if(!userExec.success){
            return {
                success: false,
                message: userExec.error
            };
        }

        /* Check via verification query */
        if(exercise.verificationQuery){
            Database.reset();
            if(exercise.setupSQL){
                Database.execute(exercise.setupSQL);
            }

            const expExec = Database.execute(exercise.expectedQuery);
            if(!expExec.success){
                return {
                    success: false,
                    message: "Exercise definition error."
                };
            }
            if(exercise.postTestSQL){
                Database.execute(exercise.postTestSQL);
            }
            const expected = Database.execute(exercise.verificationQuery);

            Database.reset();
            if(exercise.setupSQL){
                Database.execute(exercise.setupSQL);
            }
            Database.execute(userSQL);
            if(exercise.postTestSQL){
                Database.execute(exercise.postTestSQL);
            }
            const actual = Database.execute(exercise.verificationQuery);

            if(!expected.success || !actual.success){
                return {
                    success: false,
                    message: actual.error || "Could not verify schema."
                };
            }

            const comparison = this.compareResults(expected.data, actual.data, {
                strictColumns: false,
                orderSensitive: this.hasTopLevelOrderBy(exercise.verificationQuery)
            });

            return {
                success: comparison.match,
                message: comparison.match
                    ? "Schema change verified successfully."
                    : `Schema does not match expected structure. ${comparison.reason}`
            };
        }

        /* Fallback: check expectedSchema (table, columns, and optional constraints) */
        if(exercise.expectedSchema){
            const schema = exercise.expectedSchema;
            const escapedTable = String(schema.tableName || "").replace(/"/g, '""');
            const check = Database.execute(`PRAGMA table_info("${escapedTable}");`);

            if(!check.success || check.data.length === 0){
                return {
                    success: false,
                    message: `Table "${schema.tableName}" not found.`
                };
            }

            const colRows = check.data[0].values;
            const colMap = new Map(
                colRows.map(r => [
                    String(r[1]).toLowerCase(),
                    {
                        name: String(r[1]),
                        type: String(r[2] || "").trim().toUpperCase(),
                        notNull: Number(r[3]) === 1,
                        defaultVal: r[4],
                        pk: Number(r[5])
                    }
                ])
            );

            const cols = [...colMap.keys()];
            const expected = schema.columns.map(c => c.toLowerCase());

            if(JSON.stringify([...cols].sort()) !== JSON.stringify([...expected].sort())){
                return {
                    success: false,
                    message: `Expected columns: ${expected.join(", ")}. Got: ${cols.join(", ")}.`
                };
            }

            if(Array.isArray(schema.primaryKey) && schema.primaryKey.length > 0){
                const actualPk = colRows
                    .filter(r => Number(r[5]) > 0)
                    .map(r => String(r[1]).toLowerCase())
                    .sort();
                const expectedPk = schema.primaryKey.map(c => c.toLowerCase()).sort();
                if(JSON.stringify(actualPk) !== JSON.stringify(expectedPk)){
                    return {
                        success: false,
                        message: `Primary key does not match. Expected PRIMARY KEY on (${schema.primaryKey.join(", ")}).`
                    };
                }
            }

            if(Array.isArray(schema.notNull)){
                for(const reqCol of schema.notNull){
                    const info = colMap.get(reqCol.toLowerCase());
                    const isIntPk = info && info.pk > 0 && /^INT(EGER)?$/.test(info.type);
                    if(!info || (!info.notNull && !isIntPk)){
                        return {
                            success: false,
                            message: `Column "${reqCol}" must have a NOT NULL constraint.`
                        };
                    }
                }
            }

            if(schema.defaults){
                for(const [colName, expDef] of Object.entries(schema.defaults)){
                    const info = colMap.get(colName.toLowerCase());
                    const rawDef = info && info.defaultVal !== null && info.defaultVal !== undefined
                        ? String(info.defaultVal).trim()
                        : null;
                    const normalizedDef = rawDef !== null
                        ? rawDef.replace(/^(['"])(.*)\1$/, "$2")
                        : null;
                    if(normalizedDef === null || normalizedDef.toLowerCase() !== String(expDef).toLowerCase()){
                        return {
                            success: false,
                            message: `Column "${colName}" must have DEFAULT '${expDef}'.`
                        };
                    }
                }
            }

            if(Array.isArray(schema.hasDefault)){
                for(const colName of schema.hasDefault){
                    const info = colMap.get(colName.toLowerCase());
                    if(!info || info.defaultVal === null || info.defaultVal === undefined){
                        return {
                            success: false,
                            message: `Column "${colName}" must specify a DEFAULT value.`
                        };
                    }
                }
            }

            if(Array.isArray(schema.foreignKeys) && schema.foreignKeys.length > 0){
                const fkCheck = Database.execute(`PRAGMA foreign_key_list("${escapedTable}");`);
                const fkRows = (fkCheck.success && fkCheck.data.length > 0) ? fkCheck.data[0].values : [];
                for(const reqFk of schema.foreignKeys){
                    const found = fkRows.some(r =>
                        String(r[3] || "").toLowerCase() === reqFk.from.toLowerCase() &&
                        String(r[2] || "").toLowerCase() === reqFk.table.toLowerCase() &&
                        (
                            (r[4] === null && reqFk.to.toLowerCase() === "id") ||
                            String(r[4] || "").toLowerCase() === reqFk.to.toLowerCase()
                        )
                    );
                    if(!found){
                        return {
                            success: false,
                            message: `Missing FOREIGN KEY on "${reqFk.from}" referencing ${reqFk.table}(${reqFk.to}).`
                        };
                    }
                }
            }

            if(schema.reRunSafe){
                const secondRun = Database.execute(userSQL);
                if(!secondRun.success){
                    return {
                        success: false,
                        message: `Statement failed when re-executed. Make sure you use IF NOT EXISTS.`
                    };
                }
            }

            const hasBehavioralChecks =
                (Array.isArray(schema.mustSucceedSQL) && schema.mustSucceedSQL.length > 0) ||
                (Array.isArray(schema.mustFailSQL) && schema.mustFailSQL.length > 0);

            if(hasBehavioralChecks){
                Database.execute("PRAGMA foreign_keys = ON;");

                for(const probe of (schema.mustSucceedSQL || [])){
                    const res = Database.execute(probe);
                    if(!res.success){
                        Database.reset();
                        if(exercise.setupSQL) Database.execute(exercise.setupSQL);
                        Database.execute(userSQL);
                        return {
                            success: false,
                            message: `Valid test row was rejected by your table constraints: ${res.error}`
                        };
                    }
                }

                for(const probe of (schema.mustFailSQL || [])){
                    const probeSql = typeof probe === "string" ? probe : probe.sql;
                    const probeMsg = typeof probe === "string"
                        ? "Table constraints did not reject invalid data as required."
                        : probe.message;
                    const res = Database.execute(probeSql);
                    if(res.success){
                        Database.reset();
                        if(exercise.setupSQL) Database.execute(exercise.setupSQL);
                        Database.execute(userSQL);
                        return {
                            success: false,
                            message: probeMsg
                        };
                    }
                }

                // Restore clean post-DDL state without probe rows
                Database.reset();
                if(exercise.setupSQL){
                    Database.execute(exercise.setupSQL);
                }
                Database.execute(userSQL);
            }

            return {
                success: true,
                message: "Table structure and constraints are correct."
            };
        }

        return {
            success: false,
            message: "Exercise validation configuration error."
        };
    },

    /* ==========================
       MULTI-STATEMENT VALIDATION
       ========================== */

    validateMulti(exercise, userSQL){
        return this.validateDML(exercise, userSQL);
    },

    /* ==========================
       COMPARE RESULTS
       ========================== */

    compareResults(expected, actual, options = {}){
        if(expected.length !== actual.length){
            if(actual.length === 0 && expected.length > 0){
                return { match: false, reason: "Your query returned no rows." };
            }
            return { match: false, reason: "Result set structure does not match expected output." };
        }

        if(expected.length === 0 && actual.length === 0){
            return { match: true };
        }

        for(let i = 0; i < expected.length; i++){
            const res = this.compareTable(expected[i], actual[i], options);
            if(!res.match){
                return res;
            }
        }

        return { match: true };
    },

    /* ==========================
       COMPARE TABLE
       ========================== */

    compareTable(expected, actual, options = {}){
        const strictColumns = Boolean(options.strictColumns);
        const orderSensitive = Boolean(options.orderSensitive);

        const expCols = expected.columns.map(c => String(c).trim().toLowerCase());
        const actCols = actual.columns.map(c => String(c).trim().toLowerCase());

        if(expCols.length !== actCols.length){
            return {
                match: false,
                reason: `Expected ${expCols.length} column(s), got ${actCols.length}.`
            };
        }

        // Determine column mapping from expected column index -> actual column index
        let colMap = null;
        const expUnique = new Set(expCols).size === expCols.length;
        const actUnique = new Set(actCols).size === actCols.length;
        const sameColMultiset =
            JSON.stringify([...expCols].sort()) === JSON.stringify([...actCols].sort());

        if(strictColumns){
            if(!sameColMultiset){
                return {
                    match: false,
                    reason: `Column names do not match. Expected: ${expected.columns.join(", ")}.`
                };
            }
            if(expUnique && actUnique){
                colMap = expCols.map(c => actCols.indexOf(c));
            } else {
                colMap = expCols.map((_, idx) => idx);
            }
        } else if(sameColMultiset && expUnique && actUnique){
            // Align by matching column name even if selected in a different order
            colMap = expCols.map(c => actCols.indexOf(c));
        } else {
            // Flexible alias mode: align positionally
            colMap = expCols.map((_, idx) => idx);
        }

        if(expected.values.length !== actual.values.length){
            return {
                match: false,
                reason: `Expected ${expected.values.length} row(s), got ${actual.values.length}.`
            };
        }

        const expectedRows = expected.values.map(row =>
            row.map(val => this.normalizeCell(val))
        );
        const actualRows = actual.values.map(row =>
            colMap.map(actIdx => this.normalizeCell(row[actIdx]))
        );

        const sortRows = (rows) =>
            [...rows].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

        if(orderSensitive){
            if(JSON.stringify(expectedRows) === JSON.stringify(actualRows)){
                return { match: true };
            }
            // Check whether rows match if sorted (to give specific sort-order feedback!)
            if(JSON.stringify(sortRows(expectedRows)) === JSON.stringify(sortRows(actualRows))){
                return {
                    match: false,
                    reason: "Your rows match, but the sort order is incorrect. Check your ORDER BY clause."
                };
            }
            return {
                match: false,
                reason: "Result does not match expected output."
            };
        }

        const match =
            JSON.stringify(sortRows(expectedRows)) === JSON.stringify(sortRows(actualRows));

        return match
            ? { match: true }
            : { match: false, reason: "Result does not match expected output." };
    },

    /* ==========================
       NORMALIZE CELL
       ========================== */

    normalizeCell(value){
        if(value === null || value === undefined){
            return "__SQL_NULL__";
        }
        if(typeof value === "number" && Number.isFinite(value)){
            const rounded = Math.abs(value) < 1e-9 ? 0 : Number(value.toFixed(4));
            return `N:${rounded}`;
        }
        return `S:${String(value).trim()}`;
    }

};
