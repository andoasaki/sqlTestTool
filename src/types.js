/**
 * このプロジェクトで使うデータ構造の JSDoc 定義。
 * 実行時には何もエクスポートしません（エディタの補完・型チェック用）。
 */

/** @typedef {'transaction' | 'database'} IsolationMode */

/**
 * @typedef {Object} DockerConfig
 * @property {string} composeFile
 * @property {string} service
 * @property {string} image
 * @property {string} platform
 * @property {string} pid
 * @property {boolean} autoStart
 * @property {number} waitTimeoutMs
 */

/**
 * @typedef {Object} ConnectionOptions
 * @property {boolean} encrypt
 * @property {boolean} trustServerCertificate
 */

/**
 * @typedef {Object} ConnectionConfig
 * @property {string} server
 * @property {number} port
 * @property {string} user
 * @property {string} password
 * @property {string} database
 * @property {boolean} createDatabase
 * @property {ConnectionOptions} options
 */

/**
 * @typedef {Object} PathsConfig
 * @property {string | null} schema
 * @property {string | null} dacpac
 * @property {string | null} seed
 * @property {string} cases
 */

/**
 * @typedef {Object} FilesConfig
 * @property {'utf-8' | 'shift_jis'} sqlEncoding SQL ファイルの文字コード
 */

/**
 * @typedef {Object} SqlcmdConfig
 * @property {boolean} enabled `db/schema` の SQL を sqlcmd スクリプトとして前処理するか
 * @property {Record<string, string>} variables `:setvar` より先に使える変数
 */

/**
 * @typedef {Object} DefaultsConfig
 * @property {IsolationMode} isolation
 * @property {number} timeoutMs
 * @property {boolean} ordered
 * @property {boolean} strictColumns
 * @property {number} tolerance
 */

/**
 * @typedef {Object} DacpacConfig
 * @property {string} sqlPackage SqlPackage のコマンド名または絶対パス
 * @property {boolean} dropObjectsNotInSource
 * @property {boolean} blockOnPossibleDataLoss
 * @property {boolean} scriptDatabaseOptions
 * @property {boolean} ignorePermissions
 * @property {boolean} ignoreRoleMembership
 * @property {boolean} ignoreUserSettingsObjects
 * @property {boolean} ignoreLoginSids
 * @property {Record<string, string>} variables SQLCMD 変数（/v: で渡す）
 * @property {number} timeoutMs
 */

/**
 * @typedef {Object} Config
 * @property {string} path 設定ファイルの絶対パス
 * @property {string} dir 設定ファイルのあるディレクトリ
 * @property {DockerConfig} docker
 * @property {ConnectionConfig} connection
 * @property {PathsConfig} paths
 * @property {FilesConfig} files
 * @property {SqlcmdConfig} sqlcmd
 * @property {DacpacConfig} dacpac
 * @property {DefaultsConfig} defaults
 */

/**
 * mssql の型オブジェクト（sql.Int() の戻り値など）。
 * @typedef {Object} SqlType
 * @property {unknown} type
 * @property {number} [length]
 * @property {number} [precision]
 * @property {number} [scale]
 */

/**
 * @typedef {Object} ParamSpec
 * @property {string} name `@` を付けないパラメータ名
 * @property {unknown} value
 * @property {SqlType | null} type null のときは mssql の型推論に任せる
 */

/**
 * @typedef {Object} CompareOptions
 * @property {boolean} ordered
 * @property {string[]} key 差分表示に使うキー列
 * @property {string[]} exclude 比較から除外する列
 * @property {number} tolerance 数値の許容誤差
 * @property {boolean} strictColumns 期待値にない列をエラーにするか
 */

/**
 * @typedef {Object} RowCountExpectation
 * @property {number} [min]
 * @property {number} [max]
 */

/**
 * @typedef {Object} ExpectationSpec
 * @property {Array<Record<string, unknown>> | null} rows
 * @property {string | null} rowsPath
 * @property {boolean} rowsInline `rows` を case.yaml に直接書いたか
 * @property {number | RowCountExpectation | null} rowCount
 * @property {Array<Record<string, unknown>> | null} contains
 * @property {Array<Record<string, unknown>> | null} notContains
 * @property {string[] | null} columns
 */

/**
 * @typedef {Object} CaseSpec
 * @property {string} id `user/get_by_id` のような相対パス
 * @property {string} dir
 * @property {string} name
 * @property {string[]} tags
 * @property {ParamSpec[]} params
 * @property {string[]} session
 * @property {IsolationMode} isolation
 * @property {number} timeoutMs
 * @property {string | null} setupPath
 * @property {string | null} setupSql
 * @property {string} queryPath
 * @property {string} querySql
 * @property {CompareOptions} compare
 * @property {ExpectationSpec} expect
 * @property {boolean} skip
 */

/**
 * 比較失敗の 1 件分。
 * @typedef {Object} Failure
 * @property {string} type
 * @property {string} [message]
 * @property {string} [column]
 * @property {unknown} [expected]
 * @property {unknown} [actual]
 * @property {Record<string, unknown>} [row]
 * @property {Record<string, unknown>} [key]
 */

/**
 * @typedef {Object} CaseRunResult
 * @property {CaseSpec} spec
 * @property {'passed' | 'failed' | 'skipped'} status
 * @property {number} durationMs
 * @property {Error | null} error
 * @property {Failure[]} failures
 * @property {Array<Record<string, unknown>> | null} actualRows
 * @property {Record<string, import('./types.js').ColumnMeta> | null} columns
 * @property {boolean} updated
 */

/**
 * @typedef {Object} ColumnMeta
 * @property {number} index
 * @property {string} name
 * @property {number} [length]
 * @property {{ declaration?: string } | undefined} [type]
 * @property {number} [scale]
 * @property {number} [precision]
 */

/**
 * @typedef {Object} Summary
 * @property {number} total
 * @property {number} passed
 * @property {number} failed
 * @property {number} skipped
 * @property {number} updated
 * @property {number} durationMs
 */

export {};
